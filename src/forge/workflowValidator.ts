import {
  analyzeSchedule,
  findSafeMaintenanceWindows,
  simulateOutage,
} from '../core/cutsetSolver';
import {
  fetchJiraMaintenanceChanges,
  fetchSingleJiraIssueMaintenance,
  mergeMaintenanceChanges,
} from './jiraClient';
import { getOrInitProjectState } from './storage';

export interface WorkflowValidatorEvent {
  issue?: {
    id?: string;
    key?: string;
    fields?: {
      project?: { key?: string };
      summary?: string;
    };
  };
  transition?: {
    from?: { name?: string };
    to?: { name?: string };
  };
}

export interface WorkflowValidatorResult {
  result: boolean;
  errorMessage?: string;
}

/**
 * Shared gate evaluator usable by both Jira Workflow Validator and UI preview checks.
 */
export async function evaluateIssueTransitionGate(
  projectKey: string,
  issueKey: string,
  mode: 'app' | 'user' = 'app'
): Promise<{
  allowed: boolean;
  errorMessage?: string;
  collidingCutSet?: string[];
  blackoutWindow?: string;
  impactedWorkloads?: string[];
}> {
  const state = await getOrInitProjectState(projectKey);
  const [jiraFeed, currentIssueChange] = await Promise.all([
    fetchJiraMaintenanceChanges(projectKey, state.topology, mode),
    fetchSingleJiraIssueMaintenance(issueKey, state.topology, mode),
  ]);

  let merged = mergeMaintenanceChanges(state.changes, jiraFeed.issues);
  if (currentIssueChange) {
    merged = mergeMaintenanceChanges(merged, [currentIssueChange]);
  }

  const analysis = analyzeSchedule(state.topology, merged);
  const blockingCollision = analysis.collisions.find(
    (col) =>
      col.severity === 'BLACKOUT' &&
      (col.cutSetJiraKeys.includes(issueKey) ||
        merged.some((m) => m.jiraKey === issueKey))
  );

  const issueSpecificBlackout = analysis.collisions.find(
    (col) => col.severity === 'BLACKOUT' && col.cutSetJiraKeys.includes(issueKey)
  );

  const targetCollision = issueSpecificBlackout ?? blockingCollision;
  if (targetCollision && issueSpecificBlackout) {
    const safeCandidates = findSafeMaintenanceWindows(state.topology, merged, issueKey, {
      maxCandidates: 1,
    });
    const suggestion = safeCandidates[0]
      ? ` Earliest safe window: ${safeCandidates[0].startTimeIso} -> ${safeCandidates[0].endTimeIso} (${safeCandidates[0].offsetLabel}).`
      : '';

    return {
      allowed: false,
      collidingCutSet: targetCollision.cutSetJiraKeys,
      blackoutWindow: `${targetCollision.startIso} -> ${targetCollision.endIso}`,
      impactedWorkloads: targetCollision.impactedWorkloads,
      errorMessage:
        `CutSet N-0 Blackout Gate blocked ${issueKey}: overlaps with {${targetCollision.cutSetJiraKeys
          .filter((k) => k !== issueKey)
          .join(', ')}} during ${targetCollision.startIso} - ${targetCollision.endIso}, ` +
        `collapsing N+1 paths to 0 for [${targetCollision.impactedWorkloads.join(', ')}].${suggestion}`,
    };
  }

  // Also check if target nodes of the issue alone fail N-0
  const issueEntry = merged.find((m) => m.jiraKey === issueKey);
  if (issueEntry) {
    const sim = simulateOutage(state.topology, issueEntry.targetNodeIds);
    if (sim.worstState === 'BLACKOUT') {
      return {
        allowed: false,
        collidingCutSet: [issueKey],
        impactedWorkloads: sim.disconnectedWorkloads,
        errorMessage: `CutSet N-0 Gate blocked ${issueKey}: taking [${issueEntry.targetNodeIds.join(', ')}] offline alone disconnects [${sim.disconnectedWorkloads.join(', ')}].`,
      };
    }
  }

  return { allowed: true };
}

export async function workflowValidatorHandler(
  event: WorkflowValidatorEvent
): Promise<WorkflowValidatorResult> {
  const issueKey = event?.issue?.key;
  const projectKey =
    event?.issue?.fields?.project?.key ??
    (issueKey ? issueKey.split('-')[0] : undefined);

  if (!issueKey || !projectKey) {
    return { result: true };
  }

  const gate = await evaluateIssueTransitionGate(projectKey, issueKey, 'app');
  if (!gate.allowed) {
    return {
      result: false,
      errorMessage: gate.errorMessage,
    };
  }

  return { result: true };
}
