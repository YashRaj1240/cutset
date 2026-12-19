import api, { getAppContext } from '@forge/api';
import { MaintenanceChange } from '../core/types';

export interface TeamworkGraphEnrichment {
  available: boolean;
  cloudId?: string;
  enrichedByJiraKey: Record<
    string,
    Array<{ type: string; title: string; url?: string }>
  >;
  note: string;
}

const TWG_ISSUE_QUERY = `
  query CutSetJiraWorkItem($id: ID!) {
    jiraWorkItem(id: $id) {
      id
      key
      summary
      webUrl
      status {
        name
      }
    }
  }
`;

const TWG_ARTIFACTS_QUERY = `
  query CutSetIssueArtifacts($id: ID!) {
    jiraWorkItemDevelopmentArtifacts(id: $id) {
      edges {
        node {
          id
          title
          url
        }
      }
    }
  }
`;

function extractCloudId(cloudIdOverride?: string): string | undefined {
  if (cloudIdOverride) return cloudIdOverride;
  try {
    const ctx = getAppContext();
    const firstCtx = ctx.installation?.contexts?.[0];
    if (firstCtx?.cloudId) return firstCtx.cloudId;
    const raw = firstCtx?.toString() ?? ctx.installationAri?.toString();
    const match = raw?.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    return match?.[1];
  } catch {
    return undefined;
  }
}

/**
 * Enriches Jira Maintenance Changes with connected Teamwork Graph work-item context
 * and development artifacts. Gracefully degrades on sandboxes where TWG is empty or disabled.
 */
export async function enrichChangesWithTeamworkGraph(
  changes: MaintenanceChange[],
  cloudIdOverride?: string
): Promise<TeamworkGraphEnrichment> {
  const cloudId = extractCloudId(cloudIdOverride);
  const jiraChanges = changes.filter((c) => c.source === 'jira' && c.jiraIssueId).slice(0, 6);

  if (!cloudId || jiraChanges.length === 0) {
    return {
      available: false,
      cloudId,
      enrichedByJiraKey: {},
      note:
        jiraChanges.length === 0
          ? 'Seed Jira Change tickets to query live Teamwork Graph work-item ARIs.'
          : 'Cloud ID unavailable in current context; using Jira/Confluence graph.',
    };
  }

  const enrichedByJiraKey: TeamworkGraphEnrichment['enrichedByJiraKey'] = {};
  let anySucceeded = false;
  let lastErrorNote = '';

  for (const ch of jiraChanges) {
    const ari = `ari:cloud:jira:${cloudId}:issue/${ch.jiraIssueId}`;
    try {
      const res = await api.asUser().requestTeamworkGraph(TWG_ISSUE_QUERY, { id: ari });
      if (!res.ok) {
        lastErrorNote = `TWG HTTP ${res.status}`;
        continue;
      }
      const body = (await res.json()) as {
        data?: {
          jiraWorkItem?: {
            id?: string;
            key?: string;
            summary?: string;
            webUrl?: string;
            status?: { name?: string };
          };
        };
        errors?: Array<{ message?: string }>;
      };

      if (body.data?.jiraWorkItem) {
        anySucceeded = true;
        enrichedByJiraKey[ch.jiraKey] = [
          {
            type: 'twg-work-item',
            title: `${body.data.jiraWorkItem.key ?? ch.jiraKey} (${body.data.jiraWorkItem.status?.name ?? 'Synced'})`,
            url: body.data.jiraWorkItem.webUrl,
          },
        ];
      } else if (body.errors?.length) {
        lastErrorNote = body.errors[0]?.message ?? 'GraphQL error';
      }

      // Optional dev-artifact traversal
      try {
        const artRes = await api.asUser().requestTeamworkGraph(TWG_ARTIFACTS_QUERY, { id: ari });
        if (artRes.ok) {
          const artBody = (await artRes.json()) as {
            data?: {
              jiraWorkItemDevelopmentArtifacts?: {
                edges?: Array<{ node?: { id?: string; title?: string; url?: string } }>;
              };
            };
          };
          const edges = artBody.data?.jiraWorkItemDevelopmentArtifacts?.edges ?? [];
          if (edges.length > 0) {
            const existing = enrichedByJiraKey[ch.jiraKey] ?? [];
            edges.forEach((e) => {
              if (e.node?.title) {
                existing.push({
                  type: 'dev-artifact',
                  title: String(e.node.title),
                  url: e.node.url ? String(e.node.url) : undefined,
                });
              }
            });
            enrichedByJiraKey[ch.jiraKey] = existing;
          }
        }
      } catch {
        // Optional enrichment; ignore if dev-artifact scope unavailable
      }
    } catch (err) {
      lastErrorNote = err instanceof Error ? err.message : 'TWG request error';
    }
  }

  return {
    available: anySucceeded,
    cloudId,
    enrichedByJiraKey,
    note: anySucceeded
      ? `Teamwork Graph live (${Object.keys(enrichedByJiraKey).length} work-item ARIs verified via requestTeamworkGraph).`
      : `Teamwork Graph fallback active${lastErrorNote ? ` (${lastErrorNote})` : ''}.`,
  };
}
