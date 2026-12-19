import {
  CollisionWindow,
  ElementaryInterval,
  MaintenanceChange,
  OutageSimulationResult,
  RedundancyState,
  SafeWindowCandidate,
  ScheduleAnalysis,
  ScheduleVerdict,
  SingleChangeAudit,
  TopologyNode,
  TopologySpec,
  WorkloadEval,
} from './types';

const INF = 1_000_000;

interface FlowEdge {
  to: number;
  rev: number;
  cap: number;
  edgeTag?: string;
}

class MaxFlowNetwork {
  readonly adj: FlowEdge[][];

  constructor(nodeCount: number) {
    this.adj = Array.from({ length: nodeCount }, () => []);
  }

  addEdge(from: number, to: number, cap: number, edgeTag?: string): void {
    const forward: FlowEdge = { to, rev: this.adj[to].length, cap, edgeTag };
    const backward: FlowEdge = { to: from, rev: this.adj[from].length, cap: 0 };
    this.adj[from].push(forward);
    this.adj[to].push(backward);
  }

  edmondsKarp(source: number, sink: number): number {
    let totalFlow = 0;
    const n = this.adj.length;

    while (true) {
      const parentNode = new Int32Array(n).fill(-1);
      const parentEdge = new Int32Array(n).fill(-1);
      const queue: number[] = [source];
      parentNode[source] = source;

      let head = 0;
      while (head < queue.length && parentNode[sink] === -1) {
        const u = queue[head++];
        const edges = this.adj[u];
        for (let i = 0; i < edges.length; i++) {
          const e = edges[i];
          if (parentNode[e.to] === -1 && e.cap > 0) {
            parentNode[e.to] = u;
            parentEdge[e.to] = i;
            queue.push(e.to);
            if (e.to === sink) break;
          }
        }
      }

      if (parentNode[sink] === -1) break;

      let push = INF;
      for (let v = sink; v !== source; v = parentNode[v]) {
        const u = parentNode[v];
        const e = this.adj[u][parentEdge[v]];
        if (e.cap < push) push = e.cap;
      }

      for (let v = sink; v !== source; v = parentNode[v]) {
        const u = parentNode[v];
        const idx = parentEdge[v];
        const e = this.adj[u][idx];
        e.cap -= push;
        this.adj[v][e.rev].cap += push;
      }

      totalFlow += push;
    }

    return totalFlow;
  }
}

function classifyPathCount(surviving: number, required: number): RedundancyState {
  if (surviving <= 0) return 'BLACKOUT';
  if (surviving < required) return 'DEGRADED';
  return 'PROTECTED';
}

function worstOf(states: RedundancyState[]): RedundancyState {
  if (states.includes('BLACKOUT')) return 'BLACKOUT';
  if (states.includes('DEGRADED')) return 'DEGRADED';
  return 'PROTECTED';
}

/**
 * Computes exact vertex-disjoint surviving paths from topology sources to a target workload
 * under the provided set of offline nodes (Menger's Theorem via node-split max flow).
 */
export function computeWorkloadPaths(
  topology: TopologySpec,
  workload: TopologyNode,
  outageNodeIds: ReadonlySet<string>
): { survivingPaths: number; survivingEdgeIds: string[] } {
  if (outageNodeIds.has(workload.id)) {
    return { survivingPaths: 0, survivingEdgeIds: [] };
  }

  const n = topology.nodes.length;
  const nodeIndex = new Map<string, number>();
  topology.nodes.forEach((node, idx) => nodeIndex.set(node.id, idx));

  const workloadIdx = nodeIndex.get(workload.id);
  if (workloadIdx === undefined) {
    return { survivingPaths: 0, survivingEdgeIds: [] };
  }

  // Indexing: for node i in [0..n-1]: in(i) = 2*i, out(i) = 2*i + 1
  const SRC = 2 * n;
  const net = new MaxFlowNetwork(2 * n + 1);
  const sourceSet = new Set(topology.sourceNodeIds);
  const sourceUnitCap = topology.sourceNodeIds.length >= 2 ? 1 : INF;

  for (let i = 0; i < n; i++) {
    const node = topology.nodes[i];
    const inIdx = 2 * i;
    const outIdx = 2 * i + 1;

    if (outageNodeIds.has(node.id)) {
      continue; // capacity 0 -> node is offline
    }

    let internalCap = 1;
    if (node.id === workload.id) {
      internalCap = INF;
    } else if (sourceSet.has(node.id)) {
      internalCap = sourceUnitCap;
    }
    net.addEdge(inIdx, outIdx, internalCap);
  }

  for (const sId of topology.sourceNodeIds) {
    const sIdx = nodeIndex.get(sId);
    if (sIdx !== undefined && !outageNodeIds.has(sId)) {
      net.addEdge(SRC, 2 * sIdx, sourceUnitCap);
    }
  }

  const trackedForwardEdges: Array<{ uOut: number; edgeIdx: number; id: string }> = [];
  for (const edge of topology.edges) {
    const u = nodeIndex.get(edge.from);
    const v = nodeIndex.get(edge.to);
    if (u === undefined || v === undefined) continue;
    const uOut = 2 * u + 1;
    const vIn = 2 * v;
    const edgeIdx = net.adj[uOut].length;
    net.addEdge(uOut, vIn, 1, edge.id);
    trackedForwardEdges.push({ uOut, edgeIdx, id: edge.id });
  }

  const sink = 2 * workloadIdx + 1;
  const flow = net.edmondsKarp(SRC, sink);

  const survivingEdgeIds: string[] = [];
  // Any edge that either carried flow OR connects two non-outage reachable nodes on valid paths
  for (const item of trackedForwardEdges) {
    const e = net.adj[item.uOut][item.edgeIdx];
    if (e.cap === 0) {
      survivingEdgeIds.push(item.id);
    }
  }

  return { survivingPaths: flow, survivingEdgeIds };
}

/**
 * Evaluates all workload nodes in the topology under a specific set of offline nodes.
 */
export function simulateOutage(
  topology: TopologySpec,
  outageNodeIds: string[]
): OutageSimulationResult {
  const outageSet = new Set(outageNodeIds);
  const emptySet = new Set<string>();
  const workloads = topology.nodes.filter((n) => n.layer === 'workload');

  const workloadStates: WorkloadEval[] = [];
  const unionSurvivingEdges = new Set<string>();
  const disconnectedWorkloads: string[] = [];
  const degradedWorkloads: string[] = [];

  for (const wl of workloads) {
    const baseline = computeWorkloadPaths(topology, wl, emptySet);
    const current = computeWorkloadPaths(topology, wl, outageSet);
    const state = classifyPathCount(current.survivingPaths, wl.requiredPaths);

    current.survivingEdgeIds.forEach((eid) => unionSurvivingEdges.add(eid));
    if (state === 'BLACKOUT') disconnectedWorkloads.push(wl.id);
    if (state === 'DEGRADED') degradedWorkloads.push(wl.id);

    workloadStates.push({
      nodeId: wl.id,
      label: wl.label,
      requiredPaths: wl.requiredPaths,
      baselinePaths: baseline.survivingPaths,
      survivingPaths: current.survivingPaths,
      state,
      survivingEdgeIds: current.survivingEdgeIds,
    });
  }

  // Also gather edges that are physically alive (neither endpoint offline) for contextual rendering
  const worstState = worstOf(workloadStates.map((w) => w.state));

  return {
    outageNodeIds: Array.from(outageSet),
    worstState,
    workloadStates,
    survivingEdgeIds: Array.from(unionSurvivingEdges),
    disconnectedWorkloads,
    degradedWorkloads,
  };
}

/**
 * Finds an irreducible (1-minimal) subset of active maintenance changes responsible
 * for the observed failure state (BLACKOUT or DEGRADED).
 */
function findMinimalCutSetChanges(
  topology: TopologySpec,
  activeChanges: MaintenanceChange[],
  targetWorstState: RedundancyState
): { minCutJiraKeys: string[]; minCutNodeIds: string[] } {
  if (targetWorstState === 'PROTECTED' || activeChanges.length === 0) {
    return { minCutJiraKeys: [], minCutNodeIds: [] };
  }

  const evaluatesToTargetFailure = (subset: MaintenanceChange[]): boolean => {
    const nodes = subset.flatMap((c) => c.targetNodeIds);
    const sim = simulateOutage(topology, nodes);
    if (targetWorstState === 'BLACKOUT') {
      return sim.worstState === 'BLACKOUT';
    }
    return sim.worstState === 'BLACKOUT' || sim.worstState === 'DEGRADED';
  };

  let current = [...activeChanges];
  // Backward elimination: remove any change whose absence does not eliminate the target failure
  for (let i = current.length - 1; i >= 0; i--) {
    const candidate = current.filter((_, idx) => idx !== i);
    if (candidate.length > 0 && evaluatesToTargetFailure(candidate)) {
      current = candidate;
    }
  }

  const minCutJiraKeys = Array.from(new Set(current.map((c) => c.jiraKey)));
  const minCutNodeIds = Array.from(new Set(current.flatMap((c) => c.targetNodeIds)));
  return { minCutJiraKeys, minCutNodeIds };
}

function parseTimeMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function formatOffsetLabel(deltaMinutes: number): string {
  if (deltaMinutes === 0) return 'Original window';
  const sign = deltaMinutes > 0 ? '+' : '-';
  const abs = Math.abs(deltaMinutes);
  const hrs = Math.floor(abs / 60);
  const mins = abs % 60;
  if (hrs > 0 && mins > 0) return `${sign}${hrs}h ${mins}m`;
  if (hrs > 0) return `${sign}${hrs}h`;
  return `${sign}${mins}m`;
}

/**
 * Runs an exact event-driven 4D temporal sweep-line across all active maintenance changes,
 * computing elementary intervals, minimal cut-sets, individual-vs-joint safety paradoxes,
 * and an overall resilience score (0-100).
 */
export function analyzeSchedule(
  topology: TopologySpec,
  changes: MaintenanceChange[],
  analyzedAtIso: string = new Date().toISOString()
): ScheduleAnalysis {
  const activeChanges = changes
    .filter((c) => c.status !== 'Completed')
    .map((c) => ({
      ...c,
      startMs: parseTimeMs(c.startTimeIso),
      endMs: parseTimeMs(c.endTimeIso),
    }))
    .filter((c) => c.endMs > c.startMs && c.targetNodeIds.length > 0);

  const singleChangeAudit: SingleChangeAudit[] = activeChanges.map((c) => {
    const sim = simulateOutage(topology, c.targetNodeIds);
    const impacted = sim.workloadStates
      .filter((w) => w.state !== 'PROTECTED')
      .map((w) => w.label);
    return {
      jiraKey: c.jiraKey,
      summary: c.summary,
      safeAloneForBlackout: sim.worstState !== 'BLACKOUT',
      safeAloneForNPlusOne: sim.worstState === 'PROTECTED',
      worstAloneState: sim.worstState,
      aloneImpactedWorkloads: impacted,
    };
  });

  const aloneLookup = new Map(singleChangeAudit.map((a) => [a.jiraKey, a]));
  const workloads = topology.nodes.filter((n) => n.layer === 'workload');

  if (activeChanges.length === 0) {
    const baseline = simulateOutage(topology, []);
    return {
      topologyId: topology.id,
      topologyName: topology.name,
      analyzedAtIso,
      windowStartIso: analyzedAtIso,
      windowEndIso: analyzedAtIso,
      overallScore: baseline.worstState === 'PROTECTED' ? 100 : 55,
      verdict:
        baseline.worstState === 'BLACKOUT'
          ? 'BLACKOUT_CUTSET'
          : baseline.worstState === 'DEGRADED'
            ? 'ZERO_MARGIN_N0'
            : 'SAFE_N_PLUS_1',
      totalChanges: changes.length,
      activeChangesCount: 0,
      protectedWorkloadCount: baseline.workloadStates.filter((w) => w.state === 'PROTECTED').length,
      totalWorkloadCount: workloads.length,
      intervals: [],
      collisions: [],
      singleChangeAudit: [],
    };
  }

  const boundarySet = new Set<number>();
  for (const c of activeChanges) {
    boundarySet.add(c.startMs);
    boundarySet.add(c.endMs);
  }
  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);
  const windowStartIso = new Date(boundaries[0]).toISOString();
  const windowEndIso = new Date(boundaries[boundaries.length - 1]).toISOString();

  const intervals: ElementaryInterval[] = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const startMs = boundaries[i];
    const endMs = boundaries[i + 1];
    if (endMs <= startMs) continue;

    const overlapping = activeChanges.filter((c) => c.startMs <= startMs && c.endMs >= endMs);
    if (overlapping.length === 0) continue;

    const outageNodes = Array.from(new Set(overlapping.flatMap((c) => c.targetNodeIds)));
    const sim = simulateOutage(topology, outageNodes);
    const { minCutJiraKeys, minCutNodeIds } = findMinimalCutSetChanges(
      topology,
      overlapping,
      sim.worstState
    );

    const individuallySafeParadox =
      sim.worstState === 'BLACKOUT' &&
      minCutJiraKeys.length >= 2 &&
      minCutJiraKeys.every((key) => aloneLookup.get(key)?.safeAloneForBlackout === true);

    intervals.push({
      startMs,
      endMs,
      startIso: new Date(startMs).toISOString(),
      endIso: new Date(endMs).toISOString(),
      durationMinutes: Math.round((endMs - startMs) / 60_000),
      activeChangeIds: overlapping.map((c) => c.id),
      activeJiraKeys: overlapping.map((c) => c.jiraKey),
      activeOutageNodeIds: outageNodes,
      workloadStates: sim.workloadStates,
      worstState: sim.worstState,
      minCutJiraKeys,
      minCutNodeIds,
      individuallySafeParadox,
    });
  }

  // Merge contiguous intervals that share identical severity & cut-set signature
  const collisions: CollisionWindow[] = [];
  for (const iv of intervals) {
    if (iv.worstState === 'PROTECTED') continue;

    const sig = `${iv.worstState}|${iv.minCutJiraKeys.slice().sort().join(',')}`;
    const prev = collisions[collisions.length - 1];
    const prevSig = prev ? `${prev.severity}|${prev.cutSetJiraKeys.slice().sort().join(',')}` : '';
    const impacted = iv.workloadStates
      .filter((w) => w.state === iv.worstState || (iv.worstState === 'BLACKOUT' && w.state === 'BLACKOUT'))
      .map((w) => w.label);

    if (prev && prev.endIso === iv.startIso && prevSig === sig) {
      prev.endIso = iv.endIso;
      prev.durationMinutes += iv.durationMinutes;
      prev.impactedWorkloads = Array.from(new Set([...prev.impactedWorkloads, ...impacted]));
      prev.individuallySafeParadox = prev.individuallySafeParadox || iv.individuallySafeParadox;
    } else {
      const paradoxText = iv.individuallySafeParadox
        ? 'Individually safe tickets collide jointly into N-0 blackout.'
        : 'Overlapping or single-path maintenance removes redundancy.';
      collisions.push({
        id: `col-${collisions.length + 1}`,
        startIso: iv.startIso,
        endIso: iv.endIso,
        durationMinutes: iv.durationMinutes,
        severity: iv.worstState,
        cutSetJiraKeys: iv.minCutJiraKeys,
        cutSetNodeIds: iv.minCutNodeIds,
        impactedWorkloads: impacted,
        individuallySafeParadox: iv.individuallySafeParadox,
        rootCauseSummary: `${iv.worstState === 'BLACKOUT' ? 'N-0 Blackout Cut-Set' : 'N+0 Zero-Margin'} via {${iv.minCutJiraKeys.join(', ')}} affecting ${impacted.join(', ')}. ${paradoxText}`,
      });
    }
  }

  const totalBlackoutMin = collisions
    .filter((c) => c.severity === 'BLACKOUT')
    .reduce((acc, c) => acc + c.durationMinutes, 0);
  const totalDegradedMin = collisions
    .filter((c) => c.severity === 'DEGRADED')
    .reduce((acc, c) => acc + c.durationMinutes, 0);

  let score = 100;
  if (totalBlackoutMin > 0) {
    score -= Math.min(72, 42 + Math.round(totalBlackoutMin / 4));
  }
  if (totalDegradedMin > 0) {
    score -= Math.min(22, 6 + Math.round(totalDegradedMin / 30));
  }
  score = Math.max(0, Math.min(100, score));

  const verdict: ScheduleVerdict =
    totalBlackoutMin > 0
      ? 'BLACKOUT_CUTSET'
      : totalDegradedMin > 0
        ? 'ZERO_MARGIN_N0'
        : 'SAFE_N_PLUS_1';

  // Count workloads that stay protected across ALL intervals
  const protectedWorkloadCount = workloads.filter((wl) =>
    intervals.every((iv) => iv.workloadStates.find((w) => w.nodeId === wl.id)?.state === 'PROTECTED')
  ).length;

  return {
    topologyId: topology.id,
    topologyName: topology.name,
    analyzedAtIso,
    windowStartIso,
    windowEndIso,
    overallScore: score,
    verdict,
    totalChanges: changes.length,
    activeChangesCount: activeChanges.length,
    protectedWorkloadCount,
    totalWorkloadCount: workloads.length,
    intervals,
    collisions,
    singleChangeAudit,
  };
}

/**
 * Computes candidate maintenance slots for `targetJiraKey` that eliminate N-0 blackouts
 * (and preferably preserve full N+1 redundancy), ranked by smallest displacement from original time.
 */
export function findSafeMaintenanceWindows(
  topology: TopologySpec,
  changes: MaintenanceChange[],
  targetJiraKey: string,
  options?: {
    searchHorizonHours?: number;
    stepMinutes?: number;
    maxCandidates?: number;
    requireFullNPlusOne?: boolean;
  }
): SafeWindowCandidate[] {
  const target = changes.find((c) => c.jiraKey === targetJiraKey || c.id === targetJiraKey);
  if (!target) return [];

  const origStart = parseTimeMs(target.startTimeIso);
  const origEnd = parseTimeMs(target.endTimeIso);
  const durationMs = Math.max(30 * 60_000, origEnd - origStart);
  const durationMinutes = Math.round(durationMs / 60_000);

  const horizonHours = options?.searchHorizonHours ?? 36;
  const stepMs = (options?.stepMinutes ?? 30) * 60_000;
  const maxCandidates = options?.maxCandidates ?? 5;
  const requireFullNPlusOne = options?.requireFullNPlusOne ?? false;

  const otherChanges = changes.filter((c) => c.id !== target.id && c.jiraKey !== target.jiraKey);
  const searchStart = origStart - Math.min(12, Math.floor(horizonHours / 3)) * 3_600_000;
  const searchEnd = origStart + horizonHours * 3_600_000;

  // Include exact endpoint timestamps of existing changes so zero-gap tight packing works too
  const candidateStarts = new Set<number>();
  for (let t = searchStart; t <= searchEnd; t += stepMs) {
    candidateStarts.add(t);
  }
  for (const c of otherChanges) {
    const cEnd = parseTimeMs(c.endTimeIso);
    const cStart = parseTimeMs(c.startTimeIso);
    if (cEnd >= searchStart && cEnd <= searchEnd) candidateStarts.add(cEnd);
    if (cStart - durationMs >= searchStart && cStart - durationMs <= searchEnd) {
      candidateStarts.add(cStart - durationMs);
    }
  }

  const candidates: SafeWindowCandidate[] = [];
  for (const candStart of Array.from(candidateStarts).sort((a, b) => a - b)) {
    const candEnd = candStart + durationMs;
    const mutated: MaintenanceChange[] = [
      ...otherChanges,
      {
        ...target,
        startTimeIso: new Date(candStart).toISOString(),
        endTimeIso: new Date(candEnd).toISOString(),
        status: 'Scheduled',
      },
    ];

    const analysis = analyzeSchedule(topology, mutated);
    const hasBlackout = analysis.collisions.some((col) => col.severity === 'BLACKOUT');
    if (hasBlackout) continue;

    const hasDegraded = analysis.collisions.some((col) => col.severity === 'DEGRADED');
    if (requireFullNPlusOne && hasDegraded) continue;

    const deltaMinutes = Math.round((candStart - origStart) / 60_000);
    const resultSeverity = hasDegraded ? 'DEGRADED' : 'PROTECTED';

    candidates.push({
      startTimeIso: new Date(candStart).toISOString(),
      endTimeIso: new Date(candEnd).toISOString(),
      durationMinutes,
      deltaMinutesFromOriginal: deltaMinutes,
      offsetLabel: formatOffsetLabel(deltaMinutes),
      resultSeverity,
      overallScore: analysis.overallScore,
      reason:
        resultSeverity === 'PROTECTED'
          ? 'Zero blackout and full N+1 redundancy preserved across all workloads.'
          : 'Zero blackout achieved (N+0 single-path warning remains during solo window).',
    });
  }

  // Sort: prefer full PROTECTED first, then smallest absolute displacement, prefer forward shift on tie
  candidates.sort((a, b) => {
    if (a.resultSeverity !== b.resultSeverity) {
      return a.resultSeverity === 'PROTECTED' ? -1 : 1;
    }
    const diff = Math.abs(a.deltaMinutesFromOriginal) - Math.abs(b.deltaMinutesFromOriginal);
    if (diff !== 0) return diff;
    return b.deltaMinutesFromOriginal - a.deltaMinutesFromOriginal;
  });

  // Deduplicate adjacent identical-outcome slots spaced < 60m unless scarce
  const selected: SafeWindowCandidate[] = [];
  for (const c of candidates) {
    const cMs = parseTimeMs(c.startTimeIso);
    const tooClose = selected.some(
      (s) => Math.abs(parseTimeMs(s.startTimeIso) - cMs) < 60 * 60_000 && s.resultSeverity === c.resultSeverity
    );
    if (!tooClose) {
      selected.push(c);
      if (selected.length >= maxCandidates) break;
    }
  }

  return selected;
}
