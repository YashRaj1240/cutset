import Resolver from '@forge/resolver';
import {
  analyzeSchedule,
  findSafeMaintenanceWindows,
  simulateOutage,
} from './core/cutsetSolver';
import { buildPresets, getPresetById } from './core/presets';
import { MaintenanceChange } from './core/types';
import {
  analyzeScheduleActionHandler,
  findSafeWindowActionHandler,
  rescheduleWindowActionHandler,
  simulateOutageRovoActionHandler,
} from './forge/actions';
import {
  publishTopologyToConfluence,
  pullTopologyFromConfluencePage,
} from './forge/confluenceClient';
import {
  fetchJiraMaintenanceChanges,
  fetchSingleJiraIssueMaintenance,
  mergeMaintenanceChanges,
  saveIssueMaintenanceProperty,
  seedChangesIntoJira,
  updateJiraIssueScheduleAndComment,
} from './forge/jiraClient';
import {
  appendAuditEntry,
  getOrInitProjectState,
  saveConfluenceLink,
  saveProjectChanges,
  saveProjectTopology,
} from './forge/storage';
import { enrichChangesWithTeamworkGraph } from './forge/teamworkGraphClient';
import {
  evaluateIssueTransitionGate,
  workflowValidatorHandler,
} from './forge/workflowValidator';

const mainResolver = new Resolver();

function resolveProjectKey(
  payload: Record<string, unknown> | undefined,
  context: Record<string, any> | undefined
): string {
  const fromPayload = typeof payload?.projectKey === 'string' ? payload.projectKey : undefined;
  const fromCtx =
    context?.extension?.project?.key ??
    (typeof context?.extension?.issue?.key === 'string'
      ? context.extension.issue.key.split('-')[0]
      : undefined);
  return (fromPayload ?? fromCtx ?? 'CUTSET').toUpperCase();
}

mainResolver.define('getDashboardState', async ({ payload, context }) => {
  const projectKey = resolveProjectKey(payload as Record<string, unknown>, context as Record<string, any>);
  const state = await getOrInitProjectState(projectKey);
  const jiraFeed = await fetchJiraMaintenanceChanges(projectKey, state.topology, 'user');
  const merged = mergeMaintenanceChanges(state.changes, jiraFeed.issues);

  const twg = await enrichChangesWithTeamworkGraph(merged, context?.cloudId);
  const enrichedChanges = merged.map((c) => ({
    ...c,
    twgLinkedArtifacts: twg.enrichedByJiraKey[c.jiraKey] ?? c.twgLinkedArtifacts,
  }));

  const analysis = analyzeSchedule(state.topology, enrichedChanges);
  const presets = buildPresets().map((p) => ({
    id: p.id,
    label: p.label,
    industry: p.industry,
    tagline: p.tagline,
  }));

  return {
    projectKey,
    issueKey: context?.extension?.issue?.key ?? null,
    moduleKey: context?.extension?.type ?? null,
    topology: state.topology,
    changes: enrichedChanges,
    analysis,
    audit: state.audit,
    confluence: state.confluence,
    teamworkGraph: twg,
    jiraSyncStatus: {
      liveIssuesCount: jiraFeed.issues.length,
      scannedIssuesCount: jiraFeed.rawCount,
      error: jiraFeed.error ?? null,
    },
    presets,
  };
});

mainResolver.define('getIssueCutSetState', async ({ payload, context }) => {
  const projectKey = resolveProjectKey(payload as Record<string, unknown>, context as Record<string, any>);
  const issueKey = String(
    (payload as Record<string, unknown>)?.issueKey ?? context?.extension?.issue?.key ?? ''
  ).toUpperCase();

  const state = await getOrInitProjectState(projectKey);
  const [jiraFeed, issueDirect] = await Promise.all([
    fetchJiraMaintenanceChanges(projectKey, state.topology, 'user'),
    issueKey ? fetchSingleJiraIssueMaintenance(issueKey, state.topology, 'user') : Promise.resolve(null),
  ]);

  let merged = mergeMaintenanceChanges(state.changes, jiraFeed.issues);
  if (issueDirect) {
    merged = mergeMaintenanceChanges(merged, [issueDirect]);
  }

  const analysis = analyzeSchedule(state.topology, merged);
  const currentChange = merged.find((c) => c.jiraKey === issueKey) ?? null;
  const collidingWindows = analysis.collisions.filter((col) =>
    col.cutSetJiraKeys.includes(issueKey)
  );
  const safeWindows = currentChange
    ? findSafeMaintenanceWindows(state.topology, merged, issueKey, { maxCandidates: 4 })
    : [];
  const gateCheck = issueKey
    ? await evaluateIssueTransitionGate(projectKey, issueKey, 'user')
    : { allowed: true };

  return {
    projectKey,
    issueKey,
    topology: state.topology,
    currentChange,
    changes: merged,
    analysis,
    collidingWindows,
    safeWindows,
    gateCheck,
  };
});

mainResolver.define('loadPreset', async ({ payload, context }) => {
  const p = (payload ?? {}) as { presetId?: string; projectKey?: string };
  const projectKey = resolveProjectKey(p, context as Record<string, any>);
  const preset = getPresetById(p.presetId ?? 'helios-dc4');

  await saveProjectTopology(projectKey, preset.topology);
  await saveProjectChanges(projectKey, preset.changes);
  const audit = await appendAuditEntry(projectKey, {
    actor: 'Operator',
    action: 'LOADED_PRESET',
    details: `Switched topology to ${preset.label} with ${preset.changes.length} scenario changes.`,
  });

  return { ok: true, topology: preset.topology, changes: preset.changes, audit };
});

mainResolver.define('seedJiraAndConfluence', async ({ payload, context }) => {
  const p = (payload ?? {}) as { presetId?: string; projectKey?: string; includeConfluence?: boolean };
  const projectKey = resolveProjectKey(p, context as Record<string, any>);
  const state = await getOrInitProjectState(projectKey);
  const preset = p.presetId ? getPresetById(p.presetId) : null;
  const targetTopology = preset ? preset.topology : state.topology;
  const seedList = preset
    ? preset.changes
    : state.changes.filter((c) => c.source === 'seed').length > 0
      ? state.changes.filter((c) => c.source === 'seed')
      : getPresetById(state.topology.id).changes;

  if (preset) {
    await saveProjectTopology(projectKey, targetTopology);
  }

  const { createdChanges, errors } = await seedChangesIntoJira(projectKey, seedList);
  if (createdChanges.length > 0) {
    const remainingManual = state.changes.filter((c) => c.source !== 'seed');
    await saveProjectChanges(projectKey, mergeMaintenanceChanges(remainingManual, createdChanges));
  }

  let confResult: { link: any; error?: string } = { link: state.confluence };
  if (p.includeConfluence !== false) {
    confResult = await publishTopologyToConfluence(projectKey, targetTopology, state.confluence);
    if (confResult.link) {
      await saveConfluenceLink(projectKey, confResult.link);
    }
  }

  const audit = await appendAuditEntry(projectKey, {
    actor: 'CutSet Seeder',
    action: 'SEEDED_ATLASSIAN_SANDBOX',
    details: `Created ${createdChanges.length} Jira tickets${confResult.link ? ` & synced Confluence page "${confResult.link.pageTitle}"` : ''}.`,
  });

  return {
    createdCount: createdChanges.length,
    createdKeys: createdChanges.map((c) => c.jiraKey),
    jiraErrors: errors,
    confluenceLink: confResult.link,
    confluenceError: confResult.error ?? null,
    audit,
  };
});

mainResolver.define('upsertMaintenanceChange', async ({ payload, context }) => {
  const p = (payload ?? {}) as {
    projectKey?: string;
    change?: Partial<MaintenanceChange> & { jiraKey: string; targetNodeIds: string[]; startTimeIso: string; endTimeIso: string };
  };
  const projectKey = resolveProjectKey(p as Record<string, unknown>, context as Record<string, any>);
  if (!p.change || !p.change.jiraKey || !Array.isArray(p.change.targetNodeIds) || p.change.targetNodeIds.length === 0) {
    return { ok: false, error: 'Missing required change fields (jiraKey, targetNodeIds, startTimeIso, endTimeIso).' };
  }

  const startMs = Date.parse(p.change.startTimeIso);
  const endMs = Date.parse(p.change.endTimeIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { ok: false, error: 'End time must be strictly after Start time.' };
  }

  const state = await getOrInitProjectState(projectKey);
  const existing = state.changes.find((c) => c.jiraKey === p.change!.jiraKey);
  const normalized: MaintenanceChange = {
    id: existing?.id ?? `chg-${p.change.jiraKey}`,
    jiraKey: p.change.jiraKey.toUpperCase(),
    summary: p.change.summary?.trim() || existing?.summary || `Maintenance on ${p.change.targetNodeIds.join(', ')}`,
    targetNodeIds: p.change.targetNodeIds,
    startTimeIso: new Date(startMs).toISOString(),
    endTimeIso: new Date(endMs).toISOString(),
    status: p.change.status ?? existing?.status ?? 'Proposed',
    owner: p.change.owner ?? existing?.owner ?? 'Site Operator',
    riskTier: p.change.riskTier ?? existing?.riskTier ?? 'tier0',
    source: existing?.source === 'jira' ? 'jira' : p.change.source ?? 'manual',
  };

  const next = state.changes.some((c) => c.jiraKey === normalized.jiraKey)
    ? state.changes.map((c) => (c.jiraKey === normalized.jiraKey ? normalized : c))
    : [...state.changes, normalized];

  await saveProjectChanges(projectKey, next);

  let propertySynced = false;
  if (normalized.source === 'jira' || /^[A-Z]+-\d+$/.test(normalized.jiraKey)) {
    propertySynced = await saveIssueMaintenanceProperty(normalized.jiraKey, {
      targetNodeIds: normalized.targetNodeIds,
      startTimeIso: normalized.startTimeIso,
      endTimeIso: normalized.endTimeIso,
      statusOverride: normalized.status,
    });
  }

  await appendAuditEntry(projectKey, {
    actor: 'Operator',
    action: 'UPSERT_CHANGE_WINDOW',
    details: `${normalized.jiraKey} [${normalized.targetNodeIds.join(', ')}] ${normalized.startTimeIso} -> ${normalized.endTimeIso}`,
  });

  return { ok: true, change: normalized, propertySynced };
});

mainResolver.define('deleteMaintenanceChange', async ({ payload, context }) => {
  const p = (payload ?? {}) as { projectKey?: string; jiraKey?: string };
  const projectKey = resolveProjectKey(p, context as Record<string, any>);
  const state = await getOrInitProjectState(projectKey);
  const next = state.changes.filter((c) => c.jiraKey !== p.jiraKey);
  await saveProjectChanges(projectKey, next);
  await appendAuditEntry(projectKey, {
    actor: 'Operator',
    action: 'REMOVED_CHANGE',
    details: `Removed ${p.jiraKey} from active simulation.`,
  });
  return { ok: true };
});

mainResolver.define('findSafeWindows', async ({ payload, context }) => {
  const p = (payload ?? {}) as { projectKey?: string; jiraKey?: string };
  const projectKey = resolveProjectKey(p, context as Record<string, any>);
  const state = await getOrInitProjectState(projectKey);
  const jiraFeed = await fetchJiraMaintenanceChanges(projectKey, state.topology, 'user');
  const merged = mergeMaintenanceChanges(state.changes, jiraFeed.issues);
  const candidates = findSafeMaintenanceWindows(state.topology, merged, p.jiraKey ?? '', {
    maxCandidates: 5,
  });
  return { jiraKey: p.jiraKey, candidates };
});

mainResolver.define('applySafeWindow', async ({ payload, context }) => {
  const p = (payload ?? {}) as {
    projectKey?: string;
    jiraKey?: string;
    startTimeIso?: string;
    endTimeIso?: string;
  };
  const projectKey = resolveProjectKey(p, context as Record<string, any>);
  const jiraKey = String(p.jiraKey ?? '').toUpperCase();
  if (!jiraKey || !p.startTimeIso || !p.endTimeIso) {
    return { ok: false, error: 'Missing jiraKey, startTimeIso, or endTimeIso.' };
  }

  const state = await getOrInitProjectState(projectKey);
  const jiraFeed = await fetchJiraMaintenanceChanges(projectKey, state.topology, 'user');
  const merged = mergeMaintenanceChanges(state.changes, jiraFeed.issues);
  const target = merged.find((c) => c.jiraKey === jiraKey);
  if (!target) {
    return { ok: false, error: `Change ${jiraKey} not found.` };
  }

  const updated: MaintenanceChange = {
    ...target,
    startTimeIso: new Date(p.startTimeIso).toISOString(),
    endTimeIso: new Date(p.endTimeIso).toISOString(),
    status: 'Scheduled',
  };

  const next = merged.map((c) => (c.jiraKey === jiraKey ? updated : c));
  const afterAnalysis = analyzeSchedule(state.topology, next);
  await saveProjectChanges(projectKey, next);

  let jiraSync = { propertyUpdated: false, commented: false };
  if (target.source === 'jira') {
    jiraSync = await updateJiraIssueScheduleAndComment(
      jiraKey,
      updated,
      `CutSet Auto-Rescheduled ${jiraKey} to ${updated.startTimeIso} -> ${updated.endTimeIso}. Verified schedule verdict: ${afterAnalysis.verdict} (Score: ${afterAnalysis.overallScore}/100).`
    );
  }

  const audit = await appendAuditEntry(projectKey, {
    actor: 'CutSet Auto-Solver',
    action: 'APPLIED_SAFE_WINDOW',
    details: `Moved ${jiraKey} to ${updated.startTimeIso} -> ${updated.endTimeIso}. Resilience Score: ${afterAnalysis.overallScore}/100.`,
  });

  return { ok: true, updated, analysis: afterAnalysis, jiraSync, audit };
});

mainResolver.define('simulateOutage', async ({ payload, context }) => {
  const p = (payload ?? {}) as { projectKey?: string; nodeIds?: string[] };
  const projectKey = resolveProjectKey(p, context as Record<string, any>);
  const state = await getOrInitProjectState(projectKey);
  const simulation = simulateOutage(state.topology, p.nodeIds ?? []);
  return { simulation };
});

mainResolver.define('syncConfluenceTopology', async ({ payload, context }) => {
  const p = (payload ?? {}) as { projectKey?: string; direction?: 'push' | 'pull'; pageId?: string };
  const projectKey = resolveProjectKey(p, context as Record<string, any>);
  const state = await getOrInitProjectState(projectKey);

  if (p.direction === 'pull') {
    const pageId = p.pageId ?? state.confluence?.pageId;
    if (!pageId) {
      return { ok: false, error: 'No Confluence Topology page ID linked yet. Push topology first or enter a page ID.' };
    }
    const pulled = await pullTopologyFromConfluencePage(pageId);
    if (!pulled.topology) {
      return { ok: false, error: pulled.error ?? 'Unable to parse Confluence topology.' };
    }
    await saveProjectTopology(projectKey, pulled.topology);
    await saveConfluenceLink(projectKey, {
      ...(state.confluence ?? {}),
      pageId,
      pageTitle: pulled.topology.confluencePageTitle,
      lastSyncedIso: new Date().toISOString(),
    });
    await appendAuditEntry(projectKey, {
      actor: 'Confluence Sync',
      action: 'PULLED_TOPOLOGY',
      details: `Loaded "${pulled.topology.name}" (${pulled.topology.nodes.length} nodes) from Confluence page ${pageId}.`,
    });
    return { ok: true, topology: pulled.topology };
  }

  const pushed = await publishTopologyToConfluence(projectKey, state.topology, state.confluence);
  if (!pushed.link) {
    return { ok: false, error: pushed.error ?? 'Failed publishing topology to Confluence.' };
  }
  await saveConfluenceLink(projectKey, pushed.link);
  await appendAuditEntry(projectKey, {
    actor: 'Confluence Sync',
    action: 'PUSHED_TOPOLOGY',
    details: `Published "${pushed.link.pageTitle}" to Confluence space ${pushed.link.spaceName ?? 'default'}.`,
  });
  return { ok: true, link: pushed.link };
});

export const resolver = mainResolver.getDefinitions();
export const workflowValidator = workflowValidatorHandler;
export const analyzeScheduleAction = analyzeScheduleActionHandler;
export const simulateOutageRovoAction = simulateOutageRovoActionHandler;
export const findSafeWindowAction = findSafeWindowActionHandler;
export const rescheduleWindowAction = rescheduleWindowActionHandler;
