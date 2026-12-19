import React, { useCallback, useEffect, useState } from 'react';
import {
  applySafeSlot,
  fetchIssueGateState,
  IssueGateState,
  upsertChangeWindow,
} from '../bridgeClient';

interface Props {
  initialProjectKey?: string;
  initialIssueKey?: string;
}

function toDatetimeLocalUtc(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toISOString().slice(0, 16);
}

export const IssueGatePanel: React.FC<Props> = ({ initialProjectKey, initialIssueKey }) => {
  const [state, setState] = useState<IssueGateState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ text: string; isError?: boolean } | null>(null);

  const [selectedNodes, setSelectedNodes] = useState<string[]>([]);
  const [startLocal, setStartLocal] = useState('');
  const [endLocal, setEndLocal] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchIssueGateState(initialIssueKey, initialProjectKey);
      setState(data);
      if (data.currentChange) {
        setSelectedNodes(data.currentChange.targetNodeIds);
        setStartLocal(toDatetimeLocalUtc(data.currentChange.startTimeIso));
        setEndLocal(toDatetimeLocalUtc(data.currentChange.endTimeIso));
      } else {
        const defaultStart = new Date();
        defaultStart.setUTCDate(defaultStart.getUTCDate() + 1);
        defaultStart.setUTCHours(3, 0, 0, 0);
        const defaultEnd = new Date(defaultStart.getTime() + 2 * 3_600_000);
        setStartLocal(defaultStart.toISOString().slice(0, 16));
        setEndLocal(defaultEnd.toISOString().slice(0, 16));
      }
    } catch (err) {
      setBanner({
        text: err instanceof Error ? err.message : 'Failed loading CutSet issue gate.',
        isError: true,
      });
    } finally {
      setLoading(false);
    }
  }, [initialIssueKey, initialProjectKey]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleSave = async () => {
    if (!state || selectedNodes.length === 0) {
      setBanner({ text: 'Select at least one infrastructure node.', isError: true });
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      const res = await upsertChangeWindow(state.projectKey, {
        jiraKey: state.issueKey,
        targetNodeIds: selectedNodes,
        startTimeIso: `${startLocal}:00.000Z`,
        endTimeIso: `${endLocal}:00.000Z`,
        status: 'Proposed',
      });
      if (!res.ok) {
        setBanner({ text: res.error ?? 'Failed saving schedule.', isError: true });
      } else {
        setBanner({ text: `Saved CutSet window on ${state.issueKey} & re-evaluated project cut-sets.` });
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleApplyCandidate = async (startTimeIso: string, endTimeIso: string) => {
    if (!state) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await applySafeSlot(state.projectKey, state.issueKey, startTimeIso, endTimeIso);
      if (!res.ok) {
        setBanner({ text: res.error ?? 'Failed applying safe window.', isError: true });
      } else {
        setBanner({
          text: `Rescheduled ${state.issueKey} to zero-blackout window ${startTimeIso.slice(11, 16)}-${endTimeIso.slice(11, 16)} UTC.`,
        });
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  if (loading || !state) {
    return (
      <div className="issue-shell">
        <div className="card">Analyzing N+1 Redundancy & Temporal Cut-Sets…</div>
      </div>
    );
  }

  const selectableNodes = state.topology.nodes.filter((n) => n.layer !== 'workload');

  return (
    <div className="issue-shell">
      <div className="topbar" style={{ padding: '10px 12px' }}>
        <div>
          <strong style={{ fontSize: 14 }}>CutSet Redundancy Gate · {state.issueKey}</strong>
          <div className="brand-sub">{state.topology.name}</div>
        </div>
        {state.gateCheck.allowed ? (
          <span className="badge badge-emerald">✓ WORKFLOW GATE PASS</span>
        ) : (
          <span className="badge badge-crimson">
            <span className="pulse-dot" /> ⛔ GATE BLOCKED (N-0 BLACKOUT)
          </span>
        )}
      </div>

      {banner && (
        <div className={`banner ${banner.isError ? 'error' : ''}`}>
          <span>{banner.text}</span>
          <button type="button" className="btn" onClick={() => setBanner(null)}>
            Dismiss
          </button>
        </div>
      )}

      {!state.gateCheck.allowed && (
        <div className="collision-card">
          <div style={{ fontWeight: 700, color: '#fda4af' }}>
            🚨 Transition Validator Will Block Scheduling
          </div>
          <div style={{ fontSize: 12 }}>{state.gateCheck.errorMessage}</div>
        </div>
      )}

      <div className="card">
        <div className="section-header">
          <h3 className="section-title">Target Infrastructure Nodes & Maintenance Window (UTC)</h3>
        </div>
        <div className="chip-grid" style={{ marginBottom: 10 }}>
          {selectableNodes.map((n) => {
            const active = selectedNodes.includes(n.id);
            return (
              <button
                key={n.id}
                type="button"
                className={`chip ${active ? 'selected' : ''}`}
                onClick={() =>
                  setSelectedNodes((prev) =>
                    prev.includes(n.id) ? prev.filter((x) => x !== n.id) : [...prev, n.id]
                  )
                }
              >
                {active ? '✓ ' : ''}
                {n.label}
              </button>
            );
          })}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
            Start (UTC)
            <input
              type="datetime-local"
              className="input"
              value={startLocal}
              onChange={(e) => setStartLocal(e.target.value)}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11, color: '#94a3b8' }}>
            End (UTC)
            <input
              type="datetime-local"
              className="input"
              value={endLocal}
              onChange={(e) => setEndLocal(e.target.value)}
            />
          </label>
        </div>

        <button type="button" className="btn btn-primary" disabled={busy} onClick={handleSave}>
          {busy ? 'Evaluating…' : 'Save Window & Verify Cut-Sets'}
        </button>
      </div>

      {state.safeWindows.length > 0 && (
        <div className="card">
          <div className="section-header">
            <h3 className="section-title">Zero-Blackout Safe Window Suggestions</h3>
          </div>
          <div className="scroll-list">
            {state.safeWindows.map((cand) => (
              <div key={cand.startTimeIso} className="candidate-item">
                <div>
                  <div className="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                    {cand.startTimeIso.slice(0, 16).replace('T', ' ')} → {cand.endTimeIso.slice(11, 16)} UTC
                  </div>
                  <div style={{ fontSize: 11, color: '#94a3b8' }}>
                    {cand.offsetLabel} · Score {cand.overallScore}/100 · {cand.resultSeverity}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-emerald"
                  disabled={busy}
                  onClick={() => handleApplyCandidate(cand.startTimeIso, cand.endTimeIso)}
                >
                  Apply
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
