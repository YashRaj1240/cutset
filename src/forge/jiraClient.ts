import api, { route } from '@forge/api';
import {
  buildCutSetAdfDescription,
  CutSetIssueProperty,
  JiraIssueLike,
  parseMaintenanceFromJiraIssue,
} from '../core/jiraMapper';
import { MaintenanceChange, TopologySpec } from '../core/types';

const ISSUE_PROP_KEY = 'cutset.maintenance';

function requester(mode: 'user' | 'app') {
  return mode === 'app' ? api.asApp() : api.asUser();
}

export async function fetchJiraMaintenanceChanges(
  projectKey: string,
  topology: TopologySpec,
  mode: 'user' | 'app' = 'user'
): Promise<{ issues: MaintenanceChange[]; rawCount: number; error?: string }> {
  try {
    const client = requester(mode);
    const jql = `project = "${projectKey}" ORDER BY updated DESC`;
    const body = JSON.stringify({
      jql,
      maxResults: 40,
      fields: ['summary', 'description', 'status', 'assignee', 'labels'],
    });

    let res = await client.requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body,
    });

    if (res.status === 404 || res.status === 405) {
      res = await client.requestJira(route`/rest/api/3/search`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body,
      });
    }

    if (!res.ok) {
      const txt = await res.text();
      return { issues: [], rawCount: 0, error: `Jira search ${res.status}: ${txt.slice(0, 180)}` };
    }

    const json = (await res.json()) as { issues?: JiraIssueLike[] };
    const issues = Array.isArray(json.issues) ? json.issues : [];

    const parsed: MaintenanceChange[] = [];
    await Promise.all(
      issues.map(async (issue) => {
        let prop: CutSetIssueProperty | null = null;
        try {
          const propRes = await client.requestJira(
            route`/rest/api/3/issue/${issue.key}/properties/${ISSUE_PROP_KEY}`,
            { headers: { Accept: 'application/json' } }
          );
          if (propRes.ok) {
            const propJson = (await propRes.json()) as { value?: CutSetIssueProperty };
            prop = propJson.value ?? null;
          }
        } catch {
          // Ignore property lookup failures; description parser still runs
        }

        const mapped = parseMaintenanceFromJiraIssue(issue, topology, prop);
        if (mapped) {
          parsed.push(mapped);
        }
      })
    );

    return { issues: parsed, rawCount: issues.length };
  } catch (err) {
    return {
      issues: [],
      rawCount: 0,
      error: err instanceof Error ? err.message : 'Unknown Jira fetch error',
    };
  }
}

export async function fetchSingleJiraIssueMaintenance(
  issueKey: string,
  topology: TopologySpec,
  mode: 'user' | 'app' = 'user'
): Promise<MaintenanceChange | null> {
  try {
    const client = requester(mode);
    const [issueRes, propRes] = await Promise.all([
      client.requestJira(
        route`/rest/api/3/issue/${issueKey}?fields=summary,description,status,assignee,labels`,
        { headers: { Accept: 'application/json' } }
      ),
      client.requestJira(route`/rest/api/3/issue/${issueKey}/properties/${ISSUE_PROP_KEY}`, {
        headers: { Accept: 'application/json' },
      }),
    ]);

    if (!issueRes.ok) return null;
    const issue = (await issueRes.json()) as JiraIssueLike;
    let prop: CutSetIssueProperty | null = null;
    if (propRes.ok) {
      const propJson = (await propRes.json()) as { value?: CutSetIssueProperty };
      prop = propJson.value ?? null;
    }

    return parseMaintenanceFromJiraIssue(issue, topology, prop);
  } catch {
    return null;
  }
}

async function resolveDefaultIssueTypeId(projectKey: string): Promise<string | null> {
  try {
    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`, {
        headers: { Accept: 'application/json' },
      });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      issueTypes?: Array<{ id: string; name: string; subtask?: boolean }>;
      values?: Array<{ id: string; name: string; subtask?: boolean }>;
    };
    const list = (data.issueTypes ?? data.values ?? []).filter((t) => !t.subtask);
    const preferred =
      list.find((t) => /change|task|story|incident/i.test(t.name)) ?? list[0];
    return preferred?.id ?? null;
  } catch {
    return null;
  }
}

export async function seedChangesIntoJira(
  projectKey: string,
  changes: MaintenanceChange[]
): Promise<{ createdChanges: MaintenanceChange[]; errors: string[] }> {
  const issueTypeId = await resolveDefaultIssueTypeId(projectKey);
  if (!issueTypeId) {
    return {
      createdChanges: [],
      errors: [`Could not resolve an active non-subtask issue type for project ${projectKey}.`],
    };
  }

  const createdChanges: MaintenanceChange[] = [];
  const errors: string[] = [];

  for (const ch of changes) {
    try {
      const createRes = await api.asUser().requestJira(route`/rest/api/3/issue`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fields: {
            project: { key: projectKey },
            issuetype: { id: issueTypeId },
            summary: `[CutSet] ${ch.summary}`,
            description: buildCutSetAdfDescription(ch),
            labels: ['cutset-managed'],
          },
        }),
      });

      if (!createRes.ok) {
        const errText = await createRes.text();
        errors.push(`${ch.jiraKey}: Jira returned ${createRes.status} (${errText.slice(0, 140)})`);
        continue;
      }

      const created = (await createRes.json()) as { id: string; key: string };
      await saveIssueMaintenanceProperty(created.key, {
        targetNodeIds: ch.targetNodeIds,
        startTimeIso: ch.startTimeIso,
        endTimeIso: ch.endTimeIso,
        statusOverride: ch.status,
      });

      createdChanges.push({
        ...ch,
        id: `jira-${created.key}`,
        jiraKey: created.key,
        jiraIssueId: String(created.id),
        source: 'jira',
      });
    } catch (err) {
      errors.push(`${ch.jiraKey}: ${err instanceof Error ? err.message : 'create failed'}`);
    }
  }

  return { createdChanges, errors };
}

export async function saveIssueMaintenanceProperty(
  jiraKey: string,
  prop: CutSetIssueProperty
): Promise<boolean> {
  try {
    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${jiraKey}/properties/${ISSUE_PROP_KEY}`, {
        method: 'PUT',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(prop),
      });
    return res.ok;
  } catch {
    return false;
  }
}

export async function updateJiraIssueScheduleAndComment(
  jiraKey: string,
  change: MaintenanceChange,
  commentText: string
): Promise<{ propertyUpdated: boolean; commented: boolean }> {
  const propertyUpdated = await saveIssueMaintenanceProperty(jiraKey, {
    targetNodeIds: change.targetNodeIds,
    startTimeIso: change.startTimeIso,
    endTimeIso: change.endTimeIso,
    statusOverride: change.status,
  });

  let commented = false;
  try {
    const commentRes = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${jiraKey}/comment`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          body: {
            type: 'doc',
            version: 1,
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: commentText }],
              },
            ],
          },
        }),
      });
    commented = commentRes.ok;
  } catch {
    commented = false;
  }

  return { propertyUpdated, commented };
}

/**
 * Merges live Jira maintenance changes with KVS-stored changes.
 * Live Jira entries override seed placeholders with the same jiraKey.
 */
export function mergeMaintenanceChanges(
  kvsChanges: MaintenanceChange[],
  jiraChanges: MaintenanceChange[]
): MaintenanceChange[] {
  const byKey = new Map<string, MaintenanceChange>();
  for (const ch of kvsChanges) {
    byKey.set(ch.jiraKey, ch);
  }
  for (const j of jiraChanges) {
    byKey.set(j.jiraKey, j);
  }
  return Array.from(byKey.values()).sort(
    (a, b) => Date.parse(a.startTimeIso) - Date.parse(b.startTimeIso)
  );
}
