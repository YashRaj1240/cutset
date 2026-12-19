/**
 * Domain types for CutSet 4D Temporal Redundancy & Min-Cut Simulator.
 */

export type NodeLayer = 'utility' | 'power_cooling' | 'network' | 'workload';

export type RedundancyState = 'PROTECTED' | 'DEGRADED' | 'BLACKOUT';

export type ScheduleVerdict = 'SAFE_N_PLUS_1' | 'ZERO_MARGIN_N0' | 'BLACKOUT_CUTSET';

export type MaintenanceStatus =
  | 'Proposed'
  | 'Scheduled'
  | 'In Maintenance'
  | 'Completed'
  | 'Blocked';

export interface TopologyNode {
  id: string;
  label: string;
  layer: NodeLayer;
  /** Minimum vertex-disjoint paths required from utility sources (e.g., 2 for N+1). */
  requiredPaths: number;
  criticality: 'tier0' | 'tier1' | 'tier2';
  ownerName?: string;
  jiraComponent?: string;
  confluencePageId?: string;
  notes?: string;
}

export interface TopologyEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
}

export interface TopologySpec {
  id: string;
  name: string;
  industry: string;
  description: string;
  sourceNodeIds: string[];
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  confluencePageId?: string;
  confluencePageTitle?: string;
  updatedAt: string;
}

export interface MaintenanceChange {
  id: string;
  jiraKey: string;
  jiraIssueId?: string;
  summary: string;
  targetNodeIds: string[];
  startTimeIso: string;
  endTimeIso: string;
  status: MaintenanceStatus;
  owner: string;
  riskTier: 'tier0' | 'tier1' | 'tier2';
  source: 'jira' | 'seed' | 'manual';
  /** Optional Teamwork Graph enrichment metadata. */
  twgLinkedArtifacts?: Array<{
    type: string;
    title: string;
    url?: string;
  }>;
  confluenceRunbookUrl?: string;
}

export interface WorkloadEval {
  nodeId: string;
  label: string;
  requiredPaths: number;
  baselinePaths: number;
  survivingPaths: number;
  state: RedundancyState;
  survivingEdgeIds: string[];
}

export interface ElementaryInterval {
  startMs: number;
  endMs: number;
  startIso: string;
  endIso: string;
  durationMinutes: number;
  activeChangeIds: string[];
  activeJiraKeys: string[];
  activeOutageNodeIds: string[];
  workloadStates: WorkloadEval[];
  worstState: RedundancyState;
  minCutJiraKeys: string[];
  minCutNodeIds: string[];
  individuallySafeParadox: boolean;
}

export interface CollisionWindow {
  id: string;
  startIso: string;
  endIso: string;
  durationMinutes: number;
  severity: 'DEGRADED' | 'BLACKOUT';
  cutSetJiraKeys: string[];
  cutSetNodeIds: string[];
  impactedWorkloads: string[];
  individuallySafeParadox: boolean;
  rootCauseSummary: string;
}

export interface SingleChangeAudit {
  jiraKey: string;
  summary: string;
  safeAloneForBlackout: boolean;
  safeAloneForNPlusOne: boolean;
  worstAloneState: RedundancyState;
  aloneImpactedWorkloads: string[];
}

export interface ScheduleAnalysis {
  topologyId: string;
  topologyName: string;
  analyzedAtIso: string;
  windowStartIso: string;
  windowEndIso: string;
  overallScore: number;
  verdict: ScheduleVerdict;
  totalChanges: number;
  activeChangesCount: number;
  protectedWorkloadCount: number;
  totalWorkloadCount: number;
  intervals: ElementaryInterval[];
  collisions: CollisionWindow[];
  singleChangeAudit: SingleChangeAudit[];
}

export interface OutageSimulationResult {
  outageNodeIds: string[];
  worstState: RedundancyState;
  workloadStates: WorkloadEval[];
  survivingEdgeIds: string[];
  disconnectedWorkloads: string[];
  degradedWorkloads: string[];
}

export interface SafeWindowCandidate {
  startTimeIso: string;
  endTimeIso: string;
  durationMinutes: number;
  deltaMinutesFromOriginal: number;
  offsetLabel: string;
  resultSeverity: 'PROTECTED' | 'DEGRADED';
  overallScore: number;
  reason: string;
}
