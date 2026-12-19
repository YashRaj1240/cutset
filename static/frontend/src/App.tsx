import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { SafeWindowCandidate } from '../../../src/core/types';
import {
  applySafeSlot,
  DashboardState,
  fetchDashboardState,
  fetchRuntimeContext,
  findSafeSlots,
  loadPresetScenario,
  openConfluencePage,
  openJiraIssue,
  removeChangeWindow,
  runClientSimulation,
  seedSandbox,
  syncConfluence,
  upsertChangeWindow,
} from './bridgeClient';
import { IssueGatePanel } from './components/IssueGatePanel';
import { TimelineScrubber } from './components/TimelineScrubber';
import { TopologyCanvas } from './components/TopologyCanvas';

function formatShortWindow(startIso: string, endIso: string): string {
  return `${startIso.slice(5, 16).replace('T', ' ')} → ${endIso.slice(11, 16)} UTC`;
}

export const App: React.FC = () => {
  const [surface, setSurface] = useState<'loading' | 'project' | 'issue'>('loading');
  const [ctxMeta, setCtxMeta] = useState<{ projectKey: string; issueKey: string | null }>({
    projectKey: 'OPS',
    issueKey: null,
  });

  const [dash, setDash] = useState<DashboardState | null>(null);
  const [selectedPreset, setSelectedPreset] = useState('helios-dc4');
  const [playheadMs, setPlayheadMs] = useState<number>(Date.now());
  const [isPlaying, setIsPlaying] = useState(false);
  const [faultNodeIds, setFaultNodeIds] = useState<string[]>([]);
  const [busyMsg, setBusyMsg] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ text: string; isError?: boolean } | null>(null);

  // Auto-solver state
  const [solverTargetKey, setSolverTargetKey] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<SafeWindowCandidate[]>([]);

  // Add/Edit window modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [draftKey, setDraftKey] = useState('CHG-120');
  const [draftSummary, setDraftSummary] = useState('Emergency Switch Maintenance');
  const [draftNodes, setDraftNodes] = useState<string[]>([]);
  const [draftStart, setDraftStart] = useState('');
  const [draftEnd, setDraftEnd] = useState('');

  const loadDashboard = useCallback(async (projKey?: string, jumpToFirstCollision = true) => {
    const data = await fetchDashboardState(projKey);
    setDash(data);
    setSelectedPreset(data.topology.id);

    if (jumpToFirstCollision) {
      const firstBlackout = data.analysis.collisions.find((c) => c.severity === 'BLACKOUT');
      if (firstBlackout) {
        const s = Date.parse(firstBlackout.startIso);
        const e = Date.parse(firstBlackout.endIso);
        setPlayheadMs(Math.round((s + e) / 2));
      } else if (data.changes.length > 0) {
        const s = Date.parse(data.changes[0].startTimeIso);
        const e = Date.parse(data.changes[0].endTimeIso);
        setPlayheadMs(Math.round((s + e) / 2));
      }
    }
  }, []);

  useEffect(() => {
    (async () => {
      const rt = await fetchRuntimeContext();
      setCtxMeta({ projectKey: rt.projectKey, issueKey: rt.issueKey });
      const viewParam = new URLSearchParams(window.location.search).get('view');
      if (rt.moduleKey === 'cutset-issue-panel' || rt.issueKey || (!rt.inForge && viewParam === 'issue')) {
        setSurface('issue');
      } else {
        setSurface('project');
        await loadDashboard(rt.projectKey, true);
      }
    })();
  }, [loadDashboard]);

  // Playhead animation loop
  useEffect(() => {
    if (!isPlaying || !dash) return;
    const active = dash.changes.filter((c) => c.status !== 'Completed');
    if (active.length === 0) {
      setIsPlaying(false);
      return;
    }
    const minMs = Math.min(...active.map((c) => Date.parse(c.startTimeIso))) - 60 * 60_000;
    const maxMs = Math.max(...active.map((c) => Date.parse(c.endTimeIso))) + 60 * 60_000;

    const timer = window.setInterval(() => {
      setPlayheadMs((prev) => {
        const next = prev + 15 * 60_000;
        return next > maxMs ? minMs : next;
      });
    }, 280);

    return () => window.clearInterval(timer);
  }, [isPlaying, dash]);

  const maintenanceNodesAtPlayhead = useMemo(() => {
    if (!dash) return [];
    const active = dash.changes.filter(
      (c) =>
        c.status !== 'Completed' &&
        Date.parse(c.startTimeIso) <= playheadMs &&
        Date.parse(c.endTimeIso) > playheadMs
    );
    return Array.from(new Set(active.flatMap((c) => c.targetNodeIds)));
  }, [dash, playheadMs]);

  const liveSimulation = useMemo(() => {
    if (!dash) return null;
    const combinedOffline = Array.from(new Set([...maintenanceNodesAtPlayhead, ...faultNodeIds]));
    return runClientSimulation(dash.topology, combinedOffline);
  }, [dash, maintenanceNodesAtPlayhead, faultNodeIds]);

  const handlePresetSwitch = async (presetId: string) => {
    if (!dash) return;
    setBusyMsg(`Loading ${presetId} topology…`);
    setBanner(null);
    setFaultNodeIds([]);
    setCandidates([]);
    setSolverTargetKey(null);
    try {
      await loadPresetScenario(presetId, dash.projectKey);
      await loadDashboard(dash.projectKey, true);
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSeedAtlassian = async () => {
    if (!dash) return;
    setBusyMsg('Creating Jira Change tickets & Confluence Topology page…');
    setBanner(null);
    try {
      const res = await seedSandbox(selectedPreset, dash.projectKey);
      if (res.createdCount > 0) {
        setBanner({
          text: `Seeded ${res.createdCount} Jira tickets (${(res.createdKeys ?? []).join(', ')})${
            res.confluenceLink ? ` & published "${res.confluenceLink.pageTitle}" to Confluence.` : '.'
          }`,
        });
      } else {
        setBanner({
          text:
            res.confluenceError ||
            (res.jiraErrors?.[0] ?? 'Seeded locally. Connect Forge site to write live Jira issues.'),
          isError: Boolean(res.jiraErrors?.length),
        });
      }
      await loadDashboard(dash.projectKey, true);
    } finally {
      setBusyMsg(null);
    }
  };

  const handleSolveTarget = async (jiraKey: string) => {
    if (!dash) return;
    setBusyMsg(`Computing zero-blackout windows for ${jiraKey}…`);
    setSolverTargetKey(jiraKey);
    try {
      const slots = await findSafeSlots(dash.projectKey, jiraKey);
      setCandidates(slots);
      if (slots.length === 0) {
        setBanner({ text: `No conflict-free slots found for ${jiraKey} within 36h.`, isError: true });
      }
    } finally {
      setBusyMsg(null);
    }
  };

  const handleAutoResolve = async (jiraKey: string) => {
    if (!dash) return;
    setBusyMsg(`Auto-resolving N-0 blackout via earliest safe window for ${jiraKey}…`);
    setSolverTargetKey(jiraKey);
    try {
      const slots = await findSafeSlots(dash.projectKey, jiraKey);
      if (slots.length === 0) {
        setBanner({ text: `No conflict-free slots found for ${jiraKey} within 36h.`, isError: true });
        return;
      }
      const best = slots[0];
      const res = await applySafeSlot(
        dash.projectKey,
        jiraKey,
        best.startTimeIso,
        best.endTimeIso
      );
      if (res.ok) {
        setBanner({
          text: `⚡ Auto-Resolved! Moved ${jiraKey} (${best.offsetLabel}) → Resilience Score: ${best.overallScore}/100 (${best.resultSeverity}).`,
        });
        setCandidates([]);
        setSolverTargetKey(null);
        await loadDashboard(dash.projectKey, true);
      } else {
        setBanner({ text: res.error ?? 'Failed rescheduling.', isError: true });
      }
    } finally {
      setBusyMsg(null);
    }
  };

  const handleApplySlot = async (cand: SafeWindowCandidate) => {
    if (!dash || !solverTargetKey) return;
    setBusyMsg(`Rescheduling ${solverTargetKey} & verifying N+1 survival…`);
    try {
      const res = await applySafeSlot(
        dash.projectKey,
        solverTargetKey,
        cand.startTimeIso,
        cand.endTimeIso
      );
      if (res.ok) {
        setBanner({
          text: `✓ Moved ${solverTargetKey} (${cand.offsetLabel}) → New Schedule Score: ${cand.overallScore}/100 (${cand.resultSeverity}).`,
        });
        setCandidates([]);
        setSolverTargetKey(null);
        await loadDashboard(dash.projectKey, true);
      } else {
        setBanner({ text: res.error ?? 'Failed rescheduling.', isError: true });
      }
    } finally {
      setBusyMsg(null);
    }
  };

  const handleConfluencePush = async () => {
    if (!dash) return;
    setBusyMsg('Publishing Topology Spec to Confluence…');
    try {
      const res = await syncConfluence(dash.projectKey, 'push');
      if (res.ok) {
        setBanner({ text: `Published Confluence page "${res.link?.pageTitle ?? 'Topology Spec'}".` });
        await loadDashboard(dash.projectKey, false);
      } else {
        setBanner({ text: res.error ?? 'Confluence sync failed.', isError: true });
      }
    } finally {
      setBusyMsg(null);
    }
  };

  const openNewWindowModal = () => {
    if (!dash) return;
    const base = dash.changes[0] ? new Date(dash.changes[0].startTimeIso) : new Date();
    const end = new Date(base.getTime() + 2 * 3_600_000);
    setDraftKey(`CHG-${115 + dash.changes.length}`);
    setDraftSummary('Planned Maintenance Window');
    setDraftNodes([dash.topology.nodes.find((n) => n.layer !== 'workload')?.id ?? 'ups-a']);
    setDraftStart(base.toISOString().slice(0, 16));
    setDraftEnd(end.toISOString().slice(0, 16));
    setShowAddModal(true);
  };

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dash || draftNodes.length === 0) return;
    setBusyMsg(`Evaluating ${draftKey}…`);
    try {
      const res = await upsertChangeWindow(dash.projectKey, {
        jiraKey: draftKey,
        summary: draftSummary,
        targetNodeIds: draftNodes,
        startTimeIso: `${draftStart}:00.000Z`,
        endTimeIso: `${draftEnd}:00.000Z`,
        status: 'Proposed',
      });
      if (!res.ok) {
        setBanner({ text: res.error ?? 'Could not add maintenance window.', isError: true });
      } else {
        setShowAddModal(false);
        await loadDashboard(dash.projectKey, true);
      }
    } finally {
      setBusyMsg(null);
    }
  };

  if (surface === 'loading') {
    return (
      <div className="app-shell">
        <div className="card">Initializing CutSet 4D Temporal Redundancy Engine…</div>
      </div>
    );
  }

  if (surface === 'issue') {
    return (
      <IssueGatePanel
        initialProjectKey={ctxMeta.projectKey}
        initialIssueKey={ctxMeta.issueKey ?? undefined}
      />
    );
  }

  if (!dash || !liveSimulation) return null;

  const { analysis, topology } = dash;
  const blackoutCount = analysis.collisions.filter((c) => c.severity === 'BLACKOUT').length;
  const verdictBadge =
    analysis.verdict === 'BLACKOUT_CUTSET' ? (
      <span className="badge badge-crimson">
        <span className="pulse-dot" /> N-0 BLACKOUT CUT-SET
      </span>
    ) : analysis.verdict === 'ZERO_MARGIN_N0' ? (
      <span className="badge badge-amber">⚠ N+0 ZERO MARGIN</span>
    ) : (
      <span className="badge badge-emerald">✓ N+1 PROTECTED</span>
    );

  return (
    <div className="app-shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <svg width="24" height="24" viewBox="0 0 64 64" fill="none">
              <path d="M10 20H27L37 44H54" stroke="#10B981" strokeWidth="5" strokeLinecap="round" />
              <path
                d="M10 44H27L37 20H54"
                stroke="#F43F5E"
                strokeWidth="5"
                strokeLinecap="round"
                strokeDasharray="5 5"
              />
              <circle cx="10" cy="20" r="6" fill="#38BDF8" />
              <circle cx="10" cy="44" r="6" fill="#38BDF8" />
            </svg>
          </div>
          <div>
            <h1>
              CutSet <span className="badge badge-sky">{dash.projectKey}</span> {verdictBadge}
            </h1>
            <div className="brand-sub">
              {topology.name} · <span style={{ color: '#cbd5e1' }}>{topology.industry}</span>
            </div>
          </div>
        </div>

        <div className="toolbar">
          <select
            className="select"
            value={selectedPreset}
            onChange={(e) => handlePresetSwitch(e.target.value)}
            aria-label="Topology Preset"
          >
            {dash.presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>

          <button type="button" className="btn btn-primary" disabled={Boolean(busyMsg)} onClick={handleSeedAtlassian}>
            ⚡ Seed Jira + Confluence
          </button>
          <button type="button" className="btn" disabled={Boolean(busyMsg)} onClick={handleConfluencePush}>
            📄 Sync Confluence
          </button>
          <button type="button" className="btn" onClick={openNewWindowModal}>
            + Maintenance Window
          </button>
        </div>
      </header>

      {(banner || busyMsg) && (
        <div className={`banner ${banner?.isError ? 'error' : ''}`}>
          <span>{busyMsg ?? banner?.text}</span>
          {!busyMsg && banner && (
            <button type="button" className="btn" onClick={() => setBanner(null)}>
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* KPI Strip */}
      <section className="kpi-grid">
        <div className="card kpi-card" style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <svg width="58" height="58" viewBox="0 0 64 64" style={{ flexShrink: 0 }}>
            <circle cx="32" cy="32" r="25" fill="none" stroke="#1e293b" strokeWidth="7" />
            <circle
              cx="32"
              cy="32"
              r="25"
              fill="none"
              stroke={
                analysis.overallScore >= 80
                  ? '#10b981'
                  : analysis.overallScore >= 55
                    ? '#f59e0b'
                    : '#f43f5e'
              }
              strokeWidth="7"
              strokeLinecap="round"
              strokeDasharray={`${Math.round((analysis.overallScore / 100) * 157)} 157`}
              transform="rotate(-90 32 32)"
            />
            <text
              x="32"
              y="36"
              textAnchor="middle"
              fill="#f8fafc"
              fontSize="13.5"
              fontWeight="800"
              fontFamily="monospace"
            >
              {analysis.overallScore}
            </text>
          </svg>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span className="kpi-label">Resilience Score</span>
            <span
              className="kpi-value"
              style={{
                fontSize: 20,
                color:
                  analysis.overallScore >= 80
                    ? '#10b981'
                    : analysis.overallScore >= 55
                      ? '#f59e0b'
                      : '#f43f5e',
              }}
            >
              {analysis.overallScore}/100
            </span>
            <span className="kpi-sub">Menger vertex-disjoint sweep</span>
          </div>
        </div>

        <div className="card kpi-card">
          <span className="kpi-label">N-0 Blackout Cut-Sets</span>
          <span className="kpi-value" style={{ color: blackoutCount > 0 ? '#f43f5e' : '#10b981' }}>
            {blackoutCount}
          </span>
          <span className="kpi-sub">
            {blackoutCount > 0 ? 'Joint change windows sever all paths' : 'Zero simultaneous blackouts'}
          </span>
        </div>

        <div className="card kpi-card">
          <span className="kpi-label">Tier-0 Workloads N+1 Safe</span>
          <span className="kpi-value" style={{ color: '#38bdf8' }}>
            {analysis.protectedWorkloadCount}/{analysis.totalWorkloadCount}
          </span>
          <span className="kpi-sub">Across all {analysis.activeChangesCount} active windows</span>
        </div>

        <div className="card kpi-card">
          <span className="kpi-label">Atlassian Context Sync</span>
          <span className="kpi-value" style={{ fontSize: 16, marginTop: 4 }}>
            {dash.jiraSyncStatus.liveIssuesCount} Jira ·{' '}
            {dash.teamworkGraph.available ? 'TWG Live' : 'Graph Active'}
          </span>
          <span className="kpi-sub">
            {dash.confluence?.pageTitle ? (
              <button
                type="button"
                className="btn"
                style={{ padding: '2px 8px', fontSize: 11, color: '#7dd3fc' }}
                onClick={() => openConfluencePage(dash.confluence?.pageId, dash.confluence?.pageUrl)}
              >
                📄 {dash.confluence.pageTitle}
              </button>
            ) : (
              'MCP + Rovo Agent + Workflow Gate Ready'
            )}
          </span>
        </div>
      </section>

      {/* Main Workspace */}
      <section className="main-grid">
        {/* Left: Live Topology Canvas + 24h Scrubber */}
        <div className="card">
          <div className="section-header">
            <h2 className="section-title">
              Live 4D Topology & Fault-Injection Simulator
              {faultNodeIds.length > 0 && (
                <span className="badge badge-crimson">
                  +{faultNodeIds.length} Fault{faultNodeIds.length > 1 ? 's' : ''} Injected
                </span>
              )}
            </h2>
            {faultNodeIds.length > 0 && (
              <button type="button" className="btn" onClick={() => setFaultNodeIds([])}>
                Clear Faults
              </button>
            )}
          </div>

          <TopologyCanvas
            topology={topology}
            simulation={liveSimulation}
            maintenanceNodeIds={maintenanceNodesAtPlayhead}
            faultInjectedNodeIds={faultNodeIds}
            onToggleFaultNode={(id) =>
              setFaultNodeIds((prev) =>
                prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
              )
            }
          />

          <div className="legend-row">
            <span className="legend-item">
              <span className="swatch" style={{ background: '#10b981' }} /> Live Disjoint Path
            </span>
            <span className="legend-item">
              <span className="swatch" style={{ background: '#f59e0b' }} /> In Maintenance / N+0 Margin
            </span>
            <span className="legend-item">
              <span className="swatch" style={{ background: '#f43f5e' }} /> Severed Cut-Set / Blackout
            </span>
            <span className="legend-item" style={{ marginLeft: 'auto', color: '#cbd5e1' }}>
              💡 Click any infrastructure node to inject an unplanned fault
            </span>
          </div>

          <TimelineScrubber
            changes={dash.changes}
            analysis={analysis}
            playheadMs={playheadMs}
            isPlaying={isPlaying}
            onChangePlayhead={(ms) => {
              setIsPlaying(false);
              setPlayheadMs(ms);
            }}
            onTogglePlay={() => setIsPlaying((p) => !p)}
            onJumpToBlackout={() => {
              setIsPlaying(false);
              const b = analysis.collisions.find((c) => c.severity === 'BLACKOUT');
              if (b) {
                setPlayheadMs(Math.round((Date.parse(b.startIso) + Date.parse(b.endIso)) / 2));
              }
            }}
            onSelectChange={(key) => handleSolveTarget(key)}
          />
        </div>

        {/* Right: Cut-Set Collisions & Auto-Solver */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="card">
            <div className="section-header">
              <h2 className="section-title">Minimal Cut-Set Collisions & Auto-Solver</h2>
              <span className="badge badge-violet">Rovo + MCP Enabled</span>
            </div>

            {analysis.collisions.length === 0 ? (
              <div
                style={{
                  padding: 12,
                  borderRadius: 8,
                  background: 'rgba(16, 185, 129, 0.1)',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                  color: '#a7f3d0',
                }}
              >
                ✓ Zero overlapping blackouts or N+0 degradations detected across the schedule.
              </div>
            ) : (
              <div className="scroll-list">
                {analysis.collisions.map((col) => (
                  <div
                    key={col.id}
                    className={`collision-card ${col.severity === 'DEGRADED' ? 'degraded' : ''}`}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span className={`badge ${col.severity === 'BLACKOUT' ? 'badge-crimson' : 'badge-amber'}`}>
                        {col.severity === 'BLACKOUT' ? 'N-0 BLACKOUT' : 'N+0 ZERO MARGIN'} · {col.durationMinutes}m
                      </span>
                      {col.individuallySafeParadox && (
                        <span className="badge badge-sky">Individually Safe, Jointly Fatal</span>
                      )}
                    </div>

                    <div className="mono" style={{ fontSize: 11.5, color: '#f8fafc' }}>
                      {formatShortWindow(col.startIso, col.endIso)}
                    </div>
                    <div style={{ fontSize: 12, color: '#cbd5e1' }}>{col.rootCauseSummary}</div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {col.severity === 'BLACKOUT' && col.cutSetJiraKeys.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-emerald"
                          disabled={Boolean(busyMsg)}
                          onClick={() => handleAutoResolve(col.cutSetJiraKeys[col.cutSetJiraKeys.length - 1])}
                        >
                          ⚡ Auto-Resolve Blackout
                        </button>
                      )}
                      {col.cutSetJiraKeys.map((key) => (
                        <button
                          key={key}
                          type="button"
                          className="btn btn-primary"
                          onClick={() => handleSolveTarget(key)}
                        >
                          🔍 Slots for {key}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {solverTargetKey && candidates.length > 0 && (
              <div style={{ marginTop: 12, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
                <div style={{ fontWeight: 700, marginBottom: 8, fontSize: 12 }}>
                  Ranked Conflict-Free Slots for <span className="mono">{solverTargetKey}</span>:
                </div>
                <div className="scroll-list">
                  {candidates.map((cand) => (
                    <div key={cand.startTimeIso} className="candidate-item">
                      <div>
                        <div className="mono" style={{ fontWeight: 700, fontSize: 11.5 }}>
                          {formatShortWindow(cand.startTimeIso, cand.endTimeIso)}
                        </div>
                        <div style={{ fontSize: 11, color: '#94a3b8' }}>
                          {cand.offsetLabel} · Score {cand.overallScore}/100 · {cand.resultSeverity}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-emerald"
                        disabled={Boolean(busyMsg)}
                        onClick={() => handleApplySlot(cand)}
                      >
                        ✓ Apply
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Single-Change Audit Table ("Why normal ticket review missed this") */}
          <div className="card">
            <div className="section-header">
              <h2 className="section-title">Single-Ticket vs. Joint Safety Audit</h2>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>Ticket</th>
                  <th>Targets</th>
                  <th>Alone?</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {dash.changes.map((ch) => {
                  const audit = analysis.singleChangeAudit.find((a) => a.jiraKey === ch.jiraKey);
                  return (
                    <tr key={ch.id}>
                      <td className="mono" style={{ fontWeight: 700 }}>
                        <a
                          href={`#${ch.jiraKey}`}
                          style={{ color: '#7dd3fc', textDecoration: 'none' }}
                          onClick={(e) => {
                            e.preventDefault();
                            openJiraIssue(ch.jiraKey);
                          }}
                        >
                          {ch.jiraKey}
                        </a>
                        <div style={{ fontSize: 10, color: '#94a3b8', fontFamily: 'sans-serif', fontWeight: 400 }}>
                          {ch.owner}
                        </div>
                      </td>
                      <td className="mono" style={{ fontSize: 11 }}>
                        {ch.targetNodeIds.join(', ')}
                        <div style={{ fontSize: 10, color: '#94a3b8' }}>
                          {ch.startTimeIso.slice(11, 16)}–{ch.endTimeIso.slice(11, 16)}Z
                        </div>
                      </td>
                      <td>
                        {audit?.safeAloneForBlackout ? (
                          <span className="badge badge-emerald">Passes Solo</span>
                        ) : (
                          <span className="badge badge-crimson">Fails Solo</span>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '3px 7px', fontSize: 11 }}
                            onClick={() => handleSolveTarget(ch.jiraKey)}
                          >
                            Solve
                          </button>
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '3px 7px', fontSize: 11 }}
                            onClick={async () => {
                              await removeChangeWindow(dash.projectKey, ch.jiraKey);
                              await loadDashboard(dash.projectKey, false);
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Bottom: Audit Trail + Rovo / MCP Integration Cheat Sheet */}
      <section className="main-grid">
        <div className="card">
          <div className="section-header">
            <h2 className="section-title">CutSet Immutable Audit Ledger</h2>
          </div>
          <div className="scroll-list" style={{ maxHeight: 160 }}>
            {dash.audit.map((a) => (
              <div key={a.id} style={{ fontSize: 12, borderBottom: '1px solid #1c2944', paddingBottom: 6 }}>
                <span className="mono" style={{ color: '#7dd3fc', fontSize: 11 }}>
                  {a.timestampIso.slice(11, 19)}Z
                </span>{' '}
                · <strong>{a.action}</strong> — {a.details}
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <div className="section-header">
            <h2 className="section-title">Rovo Agent, MCP & Jira Workflow Gate</h2>
          </div>
          <div style={{ fontSize: 12, color: '#cbd5e1', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div>
              <strong>Rovo Agent:</strong> Ask{' '}
              <em>“Check {dash.projectKey} for N-0 blackout cut-sets”</em> or{' '}
              <em>“Find a safe maintenance window for {dash.changes[1]?.jiraKey ?? dash.changes[0]?.jiraKey ?? 'CHG-108'}”</em>.
            </div>
            <div>
              <strong>Atlassian MCP Server (`rovo:mcp`):</strong> Tools exposed:{' '}
              <span className="mono">analyze-cutset-schedule</span>,{' '}
              <span className="mono">simulate-node-outage</span>,{' '}
              <span className="mono">find-safe-window</span>,{' '}
              <span className="mono">reschedule-change-window</span>.
            </div>
            <div>
              <strong>Teamwork Graph:</strong> {dash.teamworkGraph.note}
            </div>
          </div>
        </div>
      </section>

      {/* Add Maintenance Window Modal */}
      {showAddModal && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleCreateDraft}>
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h3 className="section-title">Add Maintenance Window</h3>
              <button type="button" className="btn" onClick={() => setShowAddModal(false)}>
                Close
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
                Jira Key
                <input className="input" value={draftKey} onChange={(e) => setDraftKey(e.target.value)} required />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
                Summary
                <input
                  className="input"
                  value={draftSummary}
                  onChange={(e) => setDraftSummary(e.target.value)}
                  required
                />
              </label>
            </div>

            <div>
              <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 6 }}>Target Infrastructure Nodes</div>
              <div className="chip-grid">
                {topology.nodes
                  .filter((n) => n.layer !== 'workload')
                  .map((n) => {
                    const sel = draftNodes.includes(n.id);
                    return (
                      <button
                        key={n.id}
                        type="button"
                        className={`chip ${sel ? 'selected' : ''}`}
                        onClick={() =>
                          setDraftNodes((prev) =>
                            prev.includes(n.id) ? prev.filter((x) => x !== n.id) : [...prev, n.id]
                          )
                        }
                      >
                        {sel ? '✓ ' : ''}
                        {n.label}
                      </button>
                    );
                  })}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
                Start (UTC)
                <input
                  type="datetime-local"
                  className="input"
                  value={draftStart}
                  onChange={(e) => setDraftStart(e.target.value)}
                  required
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
                End (UTC)
                <input
                  type="datetime-local"
                  className="input"
                  value={draftEnd}
                  onChange={(e) => setDraftEnd(e.target.value)}
                  required
                />
              </label>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="btn" onClick={() => setShowAddModal(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Run CutSet Sweep & Save
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
