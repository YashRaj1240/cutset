import {
  analyzeSchedule,
  findSafeMaintenanceWindows,
  simulateOutage,
} from '../../../src/core/cutsetSolver';
import { buildPresets, getPresetById } from '../../../src/core/presets';
import type {
  MaintenanceChange,
  OutageSimulationResult,
  SafeWindowCandidate,
  ScheduleAnalysis,
  TopologySpec,
} from '../../../src/core/types';

type ForgeBridgeModule = typeof import('@forge/bridge');

let cachedBridge: ForgeBridgeModule | null = null;

function hasGlobalForgeBridge(): boolean {
  const g = globalThis as unknown as { __bridge?: { callBridge?: unknown } };
  return Boolean(g.__bridge?.callBridge);
}

async function getForgeBridge(): Promise<ForgeBridgeModule | null> {
  if (!hasGlobalForgeBridge()) {
    return null;
  }
  if (!cachedBridge) {
    cachedBridge = await import('@forge/bridge');
  }
  return cachedBridge;
}

export interface AuditEntry {
  id: string;
  timestampIso: string;
  actor: string;
  action: string;
  details: string;
}

export interface ConfluenceLinkState {
  spaceId?: string;
  spaceName?: string;
  pageId?: string;
  pageTitle?: string;
  pageUrl?: string;
  lastSyncedIso?: string;
}

export interface DashboardState {
  projectKey: string;
  issueKey: string | null;
  moduleKey: string | null;
  topology: TopologySpec;
  changes: MaintenanceChange[];
  analysis: ScheduleAnalysis;
  audit: AuditEntry[];
  confluence: ConfluenceLinkState | null;
  teamworkGraph: {
    available: boolean;
    note: string;
    enrichedByJiraKey: Record<string, Array<{ type: string; title: string; url?: string }>>;
  };
  jiraSyncStatus: {
    liveIssuesCount: number;
    scannedIssuesCount: number;
    error: string | null;
  };
  presets: Array<{ id: string; label: string; industry: string; tagline: string }>;
  isLocalPreview?: boolean;
}

export interface IssueGateState {
  projectKey: string;
  issueKey: string;
  topology: TopologySpec;
  currentChange: MaintenanceChange | null;
  changes: MaintenanceChange[];
  analysis: ScheduleAnalysis;
  collidingWindows: ScheduleAnalysis['collisions'];
  safeWindows: SafeWindowCandidate[];
  gateCheck: {
    allowed: boolean;
    errorMessage?: string;
    collidingCutSet?: string[];
    blackoutWindow?: string;
    impactedWorkloads?: string[];
  };
  isLocalPreview?: boolean;
}

async function callResolver<T>(functionKey: string, payload?: Record<string, any>): Promise<T> {
  const bridge = await getForgeBridge();
  if (!bridge) {
    throw new Error('Forge Custom UI bridge is not available.');
  }
  const res = await bridge.invoke<T>(functionKey, payload);
  return res as T;
}
// Local standalone fallback state (only used if opened outside Atlassian Forge iframe)
let localPreset = getPresetById('helios-dc4');
let localTopology: TopologySpec = localPreset.topology;
let localChanges: MaintenanceChange[] = [...localPreset.changes];
let localAudit: AuditEntry[] = [
  {
    id: 'local-1',
    timestampIso: new Date().toISOString(),
    actor: 'CutSet Simulator',
    action: 'LOCAL_PREVIEW_READY',
    details: 'Standalone preview active (deploy to Atlassian Forge for live Jira, Confluence, TWG & Rovo).',
  },
];

async function isForgeRuntime(): Promise<{ inForge: boolean; context: Record<string, any> | null }> {
  try {
    const bridge = await getForgeBridge();
    if (!bridge) {
      return { inForge: false, context: null };
    }
    const ctx = await Promise.race([
      bridge.view.getContext(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 900)),
    ]);
    if (ctx && typeof ctx === 'object') {
      return { inForge: true, context: ctx as Record<string, any> };
    }
  } catch {
    // Outside Forge iframe
  }
  return { inForge: false, context: null };
}

export async function fetchRuntimeContext(): Promise<{
  inForge: boolean;
  moduleKey: string | null;
  issueKey: string | null;
  projectKey: string;
}> {
  const { inForge, context } = await isForgeRuntime();
  if (!inForge || !context) {
    return { inForge: false, moduleKey: null, issueKey: null, projectKey: 'OPS' };
  }
  const issueKey = context?.extension?.issue?.key ?? null;
  const projectKey =
    context?.extension?.project?.key ?? (issueKey ? String(issueKey).split('-')[0] : 'OPS');
  const moduleKey = context?.moduleKey ?? context?.extension?.type ?? null;
  return { inForge: true, moduleKey, issueKey, projectKey };
}

export async function fetchDashboardState(projectKey?: string): Promise<DashboardState> {
  const { inForge } = await isForgeRuntime();
  if (inForge) {
    return callResolver<DashboardState>('getDashboardState', projectKey ? { projectKey } : {});
  }

  const analysis = analyzeSchedule(localTopology, localChanges);
  return {
    projectKey: projectKey ?? 'OPS',
    issueKey: null,
    moduleKey: null,
    topology: localTopology,
    changes: localChanges,
    analysis,
    audit: localAudit,
    confluence: null,
    teamworkGraph: {
      available: false,
      note: 'Local browser preview — deploy to Forge Demo Site to query live Teamwork Graph.',
      enrichedByJiraKey: {},
    },
    jiraSyncStatus: {
      liveIssuesCount: 0,
      scannedIssuesCount: 0,
      error: null,
    },
    presets: buildPresets().map((p) => ({
      id: p.id,
      label: p.label,
      industry: p.industry,
      tagline: p.tagline,
    })),
    isLocalPreview: true,
  };
}

export async function fetchIssueGateState(issueKey?: string, projectKey?: string): Promise<IssueGateState> {
  const { inForge } = await isForgeRuntime();
  if (inForge) {
    return callResolver<IssueGateState>('getIssueCutSetState', { issueKey, projectKey });
  }
  const key = issueKey ?? localChanges[1]?.jiraKey ?? 'CHG-108';
  const analysis = analyzeSchedule(localTopology, localChanges);
  const currentChange = localChanges.find((c) => c.jiraKey === key) ?? null;
  const collidingWindows = analysis.collisions.filter((c) => c.cutSetJiraKeys.includes(key));
  const safeWindows = currentChange
    ? findSafeMaintenanceWindows(localTopology, localChanges, key, { maxCandidates: 4 })
    : [];
  const blackout = collidingWindows.find((c) => c.severity === 'BLACKOUT');
  return {
    projectKey: projectKey ?? 'OPS',
    issueKey: key,
    topology: localTopology,
    currentChange,
    changes: localChanges,
    analysis,
    collidingWindows,
    safeWindows,
    gateCheck: blackout
      ? {
          allowed: false,
          collidingCutSet: blackout.cutSetJiraKeys,
          blackoutWindow: `${blackout.startIso} -> ${blackout.endIso}`,
          impactedWorkloads: blackout.impactedWorkloads,
          errorMessage: blackout.rootCauseSummary,
        }
      : { allowed: true },
    isLocalPreview: true,
  };
}

export async function loadPresetScenario(presetId: string, projectKey?: string): Promise<void> {
  const { inForge } = await isForgeRuntime();
  if (inForge) {
    await callResolver('loadPreset', { presetId, projectKey });
    return;
  }
  localPreset = getPresetById(presetId);
  localTopology = localPreset.topology;
  localChanges = [...localPreset.changes];
  localAudit = [
    {
      id: `loc-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      actor: 'Operator',
      action: 'LOADED_PRESET',
      details: `Switched to ${localPreset.label}`,
    },
    ...localAudit,
  ];
}

export async function seedSandbox(presetId: string, projectKey?: string): Promise<Record<string, any>> {
  const { inForge } = await isForgeRuntime();
  if (inForge) {
    return callResolver<Record<string, any>>('seedJiraAndConfluence', {
      presetId,
      projectKey,
      includeConfluence: true,
    });
  }
  await loadPresetScenario(presetId, projectKey);
  return {
    createdCount: 0,
    confluenceError: 'Seeding creates live Jira/Confluence records when running inside Atlassian Forge.',
  };
}

export async function upsertChangeWindow(
  projectKey: string,
  change: Partial<MaintenanceChange> & {
    jiraKey: string;
    targetNodeIds: string[];
    startTimeIso: string;
    endTimeIso: string;
  }
): Promise<{ ok: boolean; error?: string }> {
  const { inForge } = await isForgeRuntime();
  if (inForge) {
    return callResolver<{ ok: boolean; error?: string }>('upsertMaintenanceChange', {
      projectKey,
      change,
    });
  }
  const normalized: MaintenanceChange = {
    id: `chg-${change.jiraKey}`,
    jiraKey: change.jiraKey.toUpperCase(),
    summary: change.summary || `Maintenance on ${change.targetNodeIds.join(', ')}`,
    targetNodeIds: change.targetNodeIds,
    startTimeIso: new Date(change.startTimeIso).toISOString(),
    endTimeIso: new Date(change.endTimeIso).toISOString(),
    status: change.status ?? 'Proposed',
    owner: change.owner ?? 'Operator',
    riskTier: 'tier0',
    source: 'manual',
  };
  localChanges = localChanges.some((c) => c.jiraKey === normalized.jiraKey)
    ? localChanges.map((c) => (c.jiraKey === normalized.jiraKey ? normalized : c))
    : [...localChanges, normalized];
  return { ok: true };
}

export async function removeChangeWindow(projectKey: string, jiraKey: string): Promise<void> {
  const { inForge } = await isForgeRuntime();
  if (inForge) {
    await callResolver('deleteMaintenanceChange', { projectKey, jiraKey });
    return;
  }
  localChanges = localChanges.filter((c) => c.jiraKey !== jiraKey);
}

export async function findSafeSlots(
  projectKey: string,
  jiraKey: string
): Promise<SafeWindowCandidate[]> {
  const { inForge } = await isForgeRuntime();
  if (inForge) {
    const res = await callResolver<{ candidates: SafeWindowCandidate[] }>('findSafeWindows', {
      projectKey,
      jiraKey,
    });
    return res.candidates ?? [];
  }
  return findSafeMaintenanceWindows(localTopology, localChanges, jiraKey, { maxCandidates: 5 });
}

export async function applySafeSlot(
  projectKey: string,
  jiraKey: string,
  startTimeIso: string,
  endTimeIso: string
): Promise<{ ok: boolean; error?: string }> {
  const { inForge } = await isForgeRuntime();
  if (inForge) {
    return callResolver<{ ok: boolean; error?: string }>('applySafeWindow', {
      projectKey,
      jiraKey,
      startTimeIso,
      endTimeIso,
    });
  }
  localChanges = localChanges.map((c) =>
    c.jiraKey === jiraKey
      ? { ...c, startTimeIso, endTimeIso, status: 'Scheduled' }
      : c
  );
  localAudit = [
    {
      id: `loc-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      actor: 'CutSet Auto-Solver',
      action: 'APPLIED_SAFE_WINDOW',
      details: `Moved ${jiraKey} to ${startTimeIso} -> ${endTimeIso}`,
    },
    ...localAudit,
  ];
  return { ok: true };
}

export async function syncConfluence(
  projectKey: string,
  direction: 'push' | 'pull',
  pageId?: string
): Promise<{ ok: boolean; error?: string; link?: ConfluenceLinkState }> {
  const { inForge } = await isForgeRuntime();
  if (inForge) {
    return callResolver<{ ok: boolean; error?: string; link?: ConfluenceLinkState }>(
      'syncConfluenceTopology',
      { projectKey, direction, pageId }
    );
  }
  return { ok: false, error: 'Confluence REST sync requires Atlassian Forge runtime.' };
}

export function runClientSimulation(
  topology: TopologySpec,
  offlineNodeIds: string[]
): OutageSimulationResult {
  return simulateOutage(topology, offlineNodeIds);
}

export function openExternalUrl(url: string): void {
  if (cachedBridge?.router) {
    cachedBridge.router.open(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function openConfluencePage(pageId?: string, pageUrl?: string): void {
  if (cachedBridge?.router && pageId) {
    cachedBridge.router.open({ target: 'contentView', contentId: pageId });
    return;
  }
  if (pageUrl) {
    openExternalUrl(pageUrl);
  }
}

export function openJiraIssue(issueKey: string): void {
  if (cachedBridge?.router) {
    cachedBridge.router.open({ target: 'issue', issueKey });
  }
}
