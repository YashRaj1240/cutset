import {
  analyzeSchedule,
  findSafeMaintenanceWindows,
  simulateOutage,
} from '../core/cutsetSolver';
import {
  fetchJiraMaintenanceChanges,
  mergeMaintenanceChanges,
  updateJiraIssueScheduleAndComment,
} from './jiraClient';
import { appendAuditEntry, getOrInitProjectState, saveProjectChanges } from './storage';

interface ActionPayload {
  payload?: Record<string, unknown>;
  [key: string]: unknown;
}

function unwrapParams(event: ActionPayload): Record<string, unknown> {
  if (event && typeof event.payload === 'object' && event.payload !== null) {
    return event.payload;
  }
  return event ?? {};
}

function getString(params: Record<string, unknown>, key: string, fallback = ''): string {
  const val = params[key];
  return typeof val === 'string' && val.trim() ? val.trim() : fallback;
}

async function loadMergedProject(projectKey: string) {
  const state = await getOrInitProjectState(projectKey);
  const jiraFeed = await fetchJiraMaintenanceChanges(projectKey, state.topology, 'user');
  const changes = mergeMaintenanceChanges(state.changes, jiraFeed.issues);
  return { state, changes, jiraError: jiraFeed.error };
}

export async function analyzeScheduleActionHandler(event: ActionPayload) {
  const params = unwrapParams(event);
  const projectKey = getString(params, 'projectKey', 'OPS').toUpperCase();
  const { state, changes } = await loadMergedProject(projectKey);
  const analysis = analyzeSchedule(state.topology, changes);

  return {
    projectKey,
    topologyName: state.topology.name,
    verdict: analysis.verdict,
    overallScore: analysis.overallScore,
    activeChangesCount: analysis.activeChangesCount,
    protectedWorkloads: `${analysis.protectedWorkloadCount}/${analysis.totalWorkloadCount}`,
    collisions: analysis.collisions.map((c) => ({
      severity: c.severity,
      startIso: c.startIso,
      endIso: c.endIso,
      durationMinutes: c.durationMinutes,
      cutSetJiraKeys: c.cutSetJiraKeys,
      impactedWorkloads: c.impactedWorkloads,
      individuallySafeParadox: c.individuallySafeParadox,
      summary: c.rootCauseSummary,
    })),
    singleChangeAudit: analysis.singleChangeAudit,
  };
}

export async function simulateOutageRovoActionHandler(event: ActionPayload) {
  const params = unwrapParams(event);
  const projectKey = getString(params, 'projectKey', 'OPS').toUpperCase();
  const rawNodes = getString(params, 'nodeIds', '');
  const nodeIds = rawNodes
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const state = await getOrInitProjectState(projectKey);
  const sim = simulateOutage(state.topology, nodeIds);

  return {
    projectKey,
    topologyName: state.topology.name,
    simulatedOfflineNodes: sim.outageNodeIds,
    worstState: sim.worstState,
    disconnectedWorkloads: sim.disconnectedWorkloads,
    degradedWorkloads: sim.degradedWorkloads,
    workloads: sim.workloadStates.map((w) => ({
      nodeId: w.nodeId,
      label: w.label,
      requiredPaths: w.requiredPaths,
      survivingPaths: w.survivingPaths,
      state: w.state,
    })),
  };
}

export async function findSafeWindowActionHandler(event: ActionPayload) {
  const params = unwrapParams(event);
  const projectKey = getString(params, 'projectKey', 'OPS').toUpperCase();
  const jiraKey = getString(params, 'jiraKey', 'CHG-108').toUpperCase();

  const { state, changes } = await loadMergedProject(projectKey);
  const candidates = findSafeMaintenanceWindows(state.topology, changes, jiraKey, {
    maxCandidates: 5,
  });

  return {
    projectKey,
    jiraKey,
    candidateCount: candidates.length,
    candidates,
  };
}

export async function rescheduleWindowActionHandler(event: ActionPayload) {
  const params = unwrapParams(event);
  const projectKey = getString(params, 'projectKey', 'OPS').toUpperCase();
  const jiraKey = getString(params, 'jiraKey', '').toUpperCase();
  const startTimeIso = getString(params, 'startTimeIso', '');
  const endTimeIso = getString(params, 'endTimeIso', '');

  if (!jiraKey || !startTimeIso || !endTimeIso || Date.parse(endTimeIso) <= Date.parse(startTimeIso)) {
    return {
      updated: false,
      error: 'Provide valid jiraKey, startTimeIso, and endTimeIso (with end > start).',
    };
  }

  const { state, changes } = await loadMergedProject(projectKey);
  const target = changes.find((c) => c.jiraKey === jiraKey);
  if (!target) {
    return { updated: false, error: `Maintenance change ${jiraKey} not found in project ${projectKey}.` };
  }

  const updatedChange = {
    ...target,
    startTimeIso: new Date(startTimeIso).toISOString(),
    endTimeIso: new Date(endTimeIso).toISOString(),
    status: 'Scheduled' as const,
  };

  const nextChanges = changes.map((c) => (c.jiraKey === jiraKey ? updatedChange : c));
  const afterAnalysis = analyzeSchedule(state.topology, nextChanges);
  await saveProjectChanges(projectKey, nextChanges);

  let jiraSync = { propertyUpdated: false, commented: false };
  if (target.source === 'jira') {
    jiraSync = await updateJiraIssueScheduleAndComment(
      jiraKey,
      updatedChange,
      `CutSet Rescheduled window to ${updatedChange.startTimeIso} -> ${updatedChange.endTimeIso}. New project verdict: ${afterAnalysis.verdict} (Score ${afterAnalysis.overallScore}/100).`
    );
  }

  await appendAuditEntry(projectKey, {
    actor: 'CutSet Rovo / MCP Agent',
    action: 'RESCHEDULED_WINDOW',
    details: `${jiraKey} moved to ${updatedChange.startTimeIso} -> ${updatedChange.endTimeIso}. Score: ${afterAnalysis.overallScore}/100.`,
  });

  return {
    updated: true,
    jiraKey,
    newWindow: { startTimeIso: updatedChange.startTimeIso, endTimeIso: updatedChange.endTimeIso },
    newVerdict: afterAnalysis.verdict,
    newScore: afterAnalysis.overallScore,
    jiraSync,
  };
}
