import { NodeLayer, TopologyEdge, TopologyNode, TopologySpec } from './types';

const VALID_LAYERS: ReadonlySet<NodeLayer> = new Set([
  'utility',
  'power_cooling',
  'network',
  'workload',
]);

/**
 * Extracts plain text or JSON topology definitions from Confluence storage HTML/Markdown.
 * Supports either a JSON topology object inside <ac:structured-macro ac:name="code"> / ```json,
 * or simple pipe-delimited node/edge rows.
 */
export function parseTopologyFromConfluenceBody(
  body: string,
  pageMeta?: { id?: string; title?: string }
): TopologySpec | null {
  if (!body || typeof body !== 'string') return null;

  // 1. Try fenced JSON or CDATA JSON block
  const cdataMatch = body.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  const fenceMatch = body.match(/```json\s*([\s\S]*?)```/i);
  const rawCandidate = cdataMatch?.[1] ?? fenceMatch?.[1] ?? extractJsonObjectCandidate(body);

  if (rawCandidate) {
    try {
      const parsed = JSON.parse(rawCandidate.trim()) as Partial<TopologySpec>;
      if (Array.isArray(parsed.nodes) && Array.isArray(parsed.edges) && parsed.nodes.length > 0) {
        const nodes: TopologyNode[] = parsed.nodes
          .filter((n): n is TopologyNode => Boolean(n && n.id && n.label))
          .map((n) => ({
            id: String(n.id),
            label: String(n.label),
            layer: VALID_LAYERS.has(n.layer) ? n.layer : 'power_cooling',
            requiredPaths: typeof n.requiredPaths === 'number' && n.requiredPaths > 0 ? n.requiredPaths : 1,
            criticality: n.criticality === 'tier1' || n.criticality === 'tier2' ? n.criticality : 'tier0',
            ownerName: n.ownerName ? String(n.ownerName) : undefined,
          }));

        const nodeIds = new Set(nodes.map((n) => n.id));
        const edges: TopologyEdge[] = parsed.edges
          .filter((e) => e && nodeIds.has(String(e.from)) && nodeIds.has(String(e.to)))
          .map((e, idx) => ({
            id: e.id ? String(e.id) : `edge-${idx + 1}`,
            from: String(e.from),
            to: String(e.to),
            label: e.label ? String(e.label) : undefined,
          }));

        const sourceNodeIds =
          Array.isArray(parsed.sourceNodeIds) && parsed.sourceNodeIds.length > 0
            ? parsed.sourceNodeIds.map(String).filter((id) => nodeIds.has(id))
            : nodes.filter((n) => n.layer === 'utility').map((n) => n.id);

        if (nodes.length > 0 && sourceNodeIds.length > 0) {
          return {
            id: parsed.id ? String(parsed.id) : `conf-${pageMeta?.id ?? 'topology'}`,
            name: parsed.name ? String(parsed.name) : pageMeta?.title ?? 'Confluence Topology',
            industry: parsed.industry ? String(parsed.industry) : 'Confluence Managed Infrastructure',
            description: parsed.description ? String(parsed.description) : 'Parsed from Confluence topology spec.',
            sourceNodeIds,
            nodes,
            edges,
            confluencePageId: pageMeta?.id,
            confluencePageTitle: pageMeta?.title,
            updatedAt: new Date().toISOString(),
          };
        }
      }
    } catch {
      // Fall through to null if JSON malformed
    }
  }

  return null;
}

function extractJsonObjectCandidate(text: string): string | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  const slice = text.slice(start, end + 1);
  if (slice.includes('"nodes"') && slice.includes('"edges"')) {
    return slice;
  }
  return null;
}

/**
 * Renders a TopologySpec into clean Confluence XHTML Storage Format so teams can view and edit
 * their infrastructure topology directly in Confluence.
 */
export function renderTopologyToConfluenceStorage(topology: TopologySpec): string {
  const nodeRows = topology.nodes
    .map(
      (n) =>
        `<tr><td><code>${escapeXml(n.id)}</code></td><td>${escapeXml(n.label)}</td><td>${escapeXml(n.layer)}</td><td>${n.requiredPaths}</td><td>${escapeXml(n.ownerName ?? 'Unassigned')}</td></tr>`
    )
    .join('');

  const edgeRows = topology.edges
    .map((e) => `<tr><td><code>${escapeXml(e.from)}</code></td><td><code>${escapeXml(e.to)}</code></td></tr>`)
    .join('');

  const serialized = JSON.stringify(
    {
      id: topology.id,
      name: topology.name,
      industry: topology.industry,
      description: topology.description,
      sourceNodeIds: topology.sourceNodeIds,
      nodes: topology.nodes,
      edges: topology.edges,
    },
    null,
    2
  );

  return [
    `<p><strong>CutSet Infrastructure Topology Specification</strong> — ${escapeXml(topology.description)}</p>`,
    `<h2>Topology Nodes</h2>`,
    `<table><thead><tr><th>ID</th><th>Label</th><th>Layer</th><th>Required Paths</th><th>Owner</th></tr></thead><tbody>${nodeRows}</tbody></table>`,
    `<h2>Directed Dependency Links</h2>`,
    `<table><thead><tr><th>From</th><th>To</th></tr></thead><tbody>${edgeRows}</tbody></table>`,
    `<h2>Machine-Readable Topology Spec (CutSet Sync)</h2>`,
    `<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">json</ac:parameter><ac:plain-text-body><![CDATA[${serialized}]]></ac:plain-text-body></ac:structured-macro>`,
  ].join('\n');
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
