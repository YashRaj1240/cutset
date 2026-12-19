import { MaintenanceChange, MaintenanceStatus, TopologySpec } from './types';

export interface JiraIssueLike {
  id: string;
  key: string;
  fields: {
    summary?: string;
    description?: unknown;
    status?: { name?: string };
    assignee?: { displayName?: string } | null;
    labels?: string[];
  };
}

export interface CutSetIssueProperty {
  targetNodeIds: string[];
  startTimeIso: string;
  endTimeIso: string;
  statusOverride?: MaintenanceStatus;
}

/**
 * Extracts plain text from Jira Cloud ADF (Atlassian Document Format) or raw string descriptions.
 */
export function extractTextFromAdf(adf: unknown): string {
  if (!adf) return '';
  if (typeof adf === 'string') return adf;
  if (typeof adf !== 'object') return '';

  const node = adf as { text?: string; content?: unknown[] };
  const parts: string[] = [];
  if (typeof node.text === 'string') {
    parts.push(node.text);
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      const text = extractTextFromAdf(child);
      if (text) parts.push(text);
    }
  }
  return parts.join('\n');
}

function mapJiraStatus(statusName?: string): MaintenanceStatus {
  const s = (statusName ?? '').toLowerCase();
  if (s.includes('done') || s.includes('closed') || s.includes('complete')) return 'Completed';
  if (s.includes('progress') || s.includes('maint')) return 'In Maintenance';
  if (s.includes('sched') || s.includes('approv')) return 'Scheduled';
  if (s.includes('block')) return 'Blocked';
  return 'Proposed';
}

/**
 * Parses CutSet maintenance metadata from Jira issue property or structured [CutSet] description lines:
 *   CutSet-Nodes: ups-a, spine-b
 *   CutSet-Window: 2026-12-20T02:00:00Z -> 2026-12-20T04:00:00Z
 */
export function parseMaintenanceFromJiraIssue(
  issue: JiraIssueLike,
  topology: TopologySpec,
  propertyData?: CutSetIssueProperty | null
): MaintenanceChange | null {
  const validNodeIds = new Set(topology.nodes.map((n) => n.id));
  const summary = issue.fields.summary ?? issue.key;
  const owner = issue.fields.assignee?.displayName ?? 'Unassigned';
  const status = propertyData?.statusOverride ?? mapJiraStatus(issue.fields.status?.name);

  if (
    propertyData &&
    Array.isArray(propertyData.targetNodeIds) &&
    propertyData.targetNodeIds.length > 0 &&
    Date.parse(propertyData.startTimeIso) < Date.parse(propertyData.endTimeIso)
  ) {
    const filtered = propertyData.targetNodeIds.filter((id) => validNodeIds.has(id));
    if (filtered.length > 0) {
      return {
        id: `jira-${issue.key}`,
        jiraKey: issue.key,
        jiraIssueId: String(issue.id),
        summary,
        targetNodeIds: filtered,
        startTimeIso: new Date(propertyData.startTimeIso).toISOString(),
        endTimeIso: new Date(propertyData.endTimeIso).toISOString(),
        status,
        owner,
        riskTier: 'tier0',
        source: 'jira',
      };
    }
  }

  const descText = extractTextFromAdf(issue.fields.description);
  const nodesMatch = descText.match(/CutSet-Nodes:\s*([^\r\n]+)/i);
  const windowMatch = descText.match(
    /CutSet-Window:\s*([0-9T:\-.+Z]+)\s*(?:->|to|\.\.)\s*([0-9T:\-.+Z]+)/i
  );

  if (nodesMatch && windowMatch) {
    const parsedNodes = nodesMatch[1]
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter((id) => validNodeIds.has(id));
    const startMs = Date.parse(windowMatch[1]);
    const endMs = Date.parse(windowMatch[2]);

    if (parsedNodes.length > 0 && Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      return {
        id: `jira-${issue.key}`,
        jiraKey: issue.key,
        jiraIssueId: String(issue.id),
        summary,
        targetNodeIds: parsedNodes,
        startTimeIso: new Date(startMs).toISOString(),
        endTimeIso: new Date(endMs).toISOString(),
        status,
        owner,
        riskTier: 'tier0',
        source: 'jira',
      };
    }
  }

  return null;
}

/**
 * Formats an Atlassian Document Format (ADF) paragraph block representing a CutSet maintenance ticket.
 */
export function buildCutSetAdfDescription(change: {
  summary: string;
  targetNodeIds: string[];
  startTimeIso: string;
  endTimeIso: string;
}): Record<string, unknown> {
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: `Planned maintenance change managed by CutSet: ${change.summary}`,
          },
        ],
      },
      {
        type: 'codeBlock',
        attrs: { language: 'yaml' },
        content: [
          {
            type: 'text',
            text: [
              `CutSet-Nodes: ${change.targetNodeIds.join(', ')}`,
              `CutSet-Window: ${change.startTimeIso} -> ${change.endTimeIso}`,
            ].join('\n'),
          },
        ],
      },
    ],
  };
}
