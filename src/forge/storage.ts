import kvs from '@forge/kvs';
import { getPresetById } from '../core/presets';
import { MaintenanceChange, TopologySpec } from '../core/types';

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

function keyTopology(projectKey: string): string {
  return `cutset:project:${projectKey}:topology`;
}

function keyChanges(projectKey: string): string {
  return `cutset:project:${projectKey}:changes`;
}

function keyAudit(projectKey: string): string {
  return `cutset:project:${projectKey}:audit`;
}

function keyConfluence(projectKey: string): string {
  return `cutset:project:${projectKey}:confluence`;
}

export async function getOrInitProjectState(projectKey: string): Promise<{
  topology: TopologySpec;
  changes: MaintenanceChange[];
  audit: AuditEntry[];
  confluence: ConfluenceLinkState | null;
}> {
  const [storedTopo, storedChanges, storedAudit, storedConf] = await Promise.all([
    kvs.get<TopologySpec>(keyTopology(projectKey)),
    kvs.get<MaintenanceChange[]>(keyChanges(projectKey)),
    kvs.get<AuditEntry[]>(keyAudit(projectKey)),
    kvs.get<ConfluenceLinkState>(keyConfluence(projectKey)),
  ]);

  if (storedTopo && Array.isArray(storedChanges)) {
    return {
      topology: storedTopo,
      changes: storedChanges,
      audit: Array.isArray(storedAudit) ? storedAudit : [],
      confluence: storedConf ?? null,
    };
  }

  const preset = getPresetById('helios-dc4');
  const initAudit: AuditEntry[] = [
    {
      id: `aud-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      actor: 'CutSet Engine',
      action: 'INITIALIZED_PRESET',
      details: `Initialized ${preset.label} topology with ${preset.changes.length} sample windows.`,
    },
  ];

  await Promise.all([
    kvs.set(keyTopology(projectKey), preset.topology),
    kvs.set(keyChanges(projectKey), preset.changes),
    kvs.set(keyAudit(projectKey), initAudit),
  ]);

  return {
    topology: preset.topology,
    changes: preset.changes,
    audit: initAudit,
    confluence: storedConf ?? null,
  };
}

export async function saveProjectTopology(projectKey: string, topology: TopologySpec): Promise<void> {
  await kvs.set(keyTopology(projectKey), topology);
}

export async function saveProjectChanges(projectKey: string, changes: MaintenanceChange[]): Promise<void> {
  await kvs.set(keyChanges(projectKey), changes);
}

export async function saveConfluenceLink(
  projectKey: string,
  link: ConfluenceLinkState
): Promise<void> {
  await kvs.set(keyConfluence(projectKey), link);
}

export async function appendAuditEntry(
  projectKey: string,
  entry: Omit<AuditEntry, 'id' | 'timestampIso'>
): Promise<AuditEntry[]> {
  const existing = (await kvs.get<AuditEntry[]>(keyAudit(projectKey))) ?? [];
  const next: AuditEntry[] = [
    {
      id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestampIso: new Date().toISOString(),
      ...entry,
    },
    ...existing,
  ].slice(0, 50);
  await kvs.set(keyAudit(projectKey), next);
  return next;
}
