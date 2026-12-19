import { MaintenanceChange, TopologySpec } from './types';

export interface CutSetPreset {
  id: string;
  label: string;
  industry: string;
  tagline: string;
  topology: TopologySpec;
  changes: MaintenanceChange[];
}

function utcAt(baseDateIso: string, addHours: number, addMinutes = 0): string {
  const base = new Date(baseDateIso);
  base.setUTCHours(0, 0, 0, 0);
  const ms = base.getTime() + addHours * 3_600_000 + addMinutes * 60_000;
  return new Date(ms).toISOString();
}

export function buildPresets(referenceIso: string = new Date().toISOString()): CutSetPreset[] {
  const baseDay = new Date(referenceIso);
  baseDay.setUTCDate(baseDay.getUTCDate() + 1);
  const dayIso = baseDay.toISOString();

  // 1. AI Data Center Power, Cooling & Spine Fabric (Helios-DC4)
  const dcTopology: TopologySpec = {
    id: 'helios-dc4',
    name: 'Helios-DC4 AI Data Center (Power + Cooling + Fabric)',
    industry: 'AI Data Centers & Critical Cloud Infra',
    description:
      'Dual-substation N+1 electrical and fabric architecture powering Tier-0 GPU training and inference workloads.',
    sourceNodeIds: ['sub-north', 'sub-south'],
    updatedAt: referenceIso,
    nodes: [
      {
        id: 'sub-north',
        label: 'Grid Substation North',
        layer: 'utility',
        requiredPaths: 1,
        criticality: 'tier0',
        ownerName: 'Marcus Vance (Grid Ops)',
      },
      {
        id: 'sub-south',
        label: 'Grid Substation South',
        layer: 'utility',
        requiredPaths: 1,
        criticality: 'tier0',
        ownerName: 'Priya Nair (Grid Ops)',
      },
      {
        id: 'ups-a',
        label: 'UPS Bank A (2.4 MW)',
        layer: 'power_cooling',
        requiredPaths: 1,
        criticality: 'tier0',
        ownerName: 'Elena Rostova (Facilities)',
        jiraComponent: 'power-a',
      },
      {
        id: 'ups-b',
        label: 'UPS Bank B (2.4 MW)',
        layer: 'power_cooling',
        requiredPaths: 1,
        criticality: 'tier0',
        ownerName: 'David Park (Facilities)',
        jiraComponent: 'power-b',
      },
      {
        id: 'chiller-a',
        label: 'Chiller Loop A',
        layer: 'power_cooling',
        requiredPaths: 1,
        criticality: 'tier1',
        ownerName: 'Elena Rostova (Facilities)',
      },
      {
        id: 'chiller-b',
        label: 'Chiller Loop B',
        layer: 'power_cooling',
        requiredPaths: 1,
        criticality: 'tier1',
        ownerName: 'David Park (Facilities)',
      },
      {
        id: 'spine-a',
        label: 'Core Spine Switch A',
        layer: 'network',
        requiredPaths: 1,
        criticality: 'tier0',
        ownerName: 'Liam OConnor (NetEng)',
      },
      {
        id: 'spine-b',
        label: 'Core Spine Switch B',
        layer: 'network',
        requiredPaths: 1,
        criticality: 'tier0',
        ownerName: 'Sofia Chen (NetEng)',
      },
      {
        id: 'wl-gpu',
        label: 'AI Training Cluster H200',
        layer: 'workload',
        requiredPaths: 2,
        criticality: 'tier0',
        ownerName: 'ML Platform SRE',
      },
      {
        id: 'wl-infer',
        label: 'Prod Inference Gateway',
        layer: 'workload',
        requiredPaths: 2,
        criticality: 'tier0',
        ownerName: 'API Platform SRE',
      },
      {
        id: 'wl-nvme',
        label: 'NVMe Telemetry Vault',
        layer: 'workload',
        requiredPaths: 2,
        criticality: 'tier1',
        ownerName: 'Storage Infra',
      },
    ],
    edges: [
      { id: 'e1', from: 'sub-north', to: 'ups-a' },
      { id: 'e2', from: 'ups-a', to: 'chiller-a' },
      { id: 'e3', from: 'chiller-a', to: 'spine-a' },
      { id: 'e4', from: 'sub-south', to: 'ups-b' },
      { id: 'e5', from: 'ups-b', to: 'chiller-b' },
      { id: 'e6', from: 'chiller-b', to: 'spine-b' },
      { id: 'e7', from: 'spine-a', to: 'wl-gpu' },
      { id: 'e8', from: 'spine-b', to: 'wl-gpu' },
      { id: 'e9', from: 'spine-a', to: 'wl-infer' },
      { id: 'e10', from: 'spine-b', to: 'wl-infer' },
      { id: 'e11', from: 'spine-a', to: 'wl-nvme' },
      { id: 'e12', from: 'spine-b', to: 'wl-nvme' },
    ],
  };

  const dcChanges: MaintenanceChange[] = [
    {
      id: 'seed-dc-1',
      jiraKey: 'CHG-101',
      summary: 'UPS Bank A Capacitor Bank Preventive Swap',
      targetNodeIds: ['ups-a'],
      startTimeIso: utcAt(dayIso, 2, 0),
      endTimeIso: utcAt(dayIso, 4, 0),
      status: 'Scheduled',
      owner: 'Elena Rostova',
      riskTier: 'tier0',
      source: 'seed',
    },
    {
      id: 'seed-dc-2',
      jiraKey: 'CHG-108',
      summary: 'Core Spine Switch B Linecard Firmware Flash',
      targetNodeIds: ['spine-b'],
      startTimeIso: utcAt(dayIso, 3, 0),
      endTimeIso: utcAt(dayIso, 5, 0),
      status: 'Proposed',
      owner: 'Sofia Chen',
      riskTier: 'tier0',
      source: 'seed',
    },
    {
      id: 'seed-dc-3',
      jiraKey: 'CHG-112',
      summary: 'Chiller Loop A Thermal Valve Calibration',
      targetNodeIds: ['chiller-a'],
      startTimeIso: utcAt(dayIso, 9, 0),
      endTimeIso: utcAt(dayIso, 11, 0),
      status: 'Scheduled',
      owner: 'David Park',
      riskTier: 'tier1',
      source: 'seed',
    },
  ];

  // 2. Regional Hospital Critical Life-Support Infrastructure
  const hospitalTopology: TopologySpec = {
    id: 'st-jude-trauma',
    name: 'St. Jude Trauma Wing (Power & Medical Gas N+1)',
    industry: 'Healthcare Facilities & Clinical Engineering',
    description:
      'Dual-generator electrical transfer and redundant medical oxygen manifolds protecting ICU, OR, and MRI suites.',
    sourceNodeIds: ['grid-primary', 'diesel-backup'],
    updatedAt: referenceIso,
    nodes: [
      { id: 'grid-primary', label: 'Municipal Grid 13.8kV', layer: 'utility', requiredPaths: 1, criticality: 'tier0' },
      { id: 'diesel-backup', label: 'Diesel Gen Plant B', layer: 'utility', requiredPaths: 1, criticality: 'tier0' },
      { id: 'ats-a', label: 'Automatic Transfer Switch A', layer: 'power_cooling', requiredPaths: 1, criticality: 'tier0' },
      { id: 'ats-b', label: 'Automatic Transfer Switch B', layer: 'power_cooling', requiredPaths: 1, criticality: 'tier0' },
      { id: 'o2-a', label: 'O2 Bulk Manifold North', layer: 'network', requiredPaths: 1, criticality: 'tier0' },
      { id: 'o2-b', label: 'O2 Reserve Manifold South', layer: 'network', requiredPaths: 1, criticality: 'tier0' },
      { id: 'icu-wing', label: 'ICU Life Support Ward', layer: 'workload', requiredPaths: 2, criticality: 'tier0' },
      { id: 'or-suites', label: 'Trauma OR Suites 1-4', layer: 'workload', requiredPaths: 2, criticality: 'tier0' },
      { id: 'mri-cryo', label: 'MRI Cryo-Cooler Bay', layer: 'workload', requiredPaths: 2, criticality: 'tier1' },
    ],
    edges: [
      { id: 'h1', from: 'grid-primary', to: 'ats-a' },
      { id: 'h2', from: 'diesel-backup', to: 'ats-b' },
      { id: 'h3', from: 'ats-a', to: 'o2-a' },
      { id: 'h4', from: 'ats-b', to: 'o2-b' },
      { id: 'h5', from: 'o2-a', to: 'icu-wing' },
      { id: 'h6', from: 'o2-b', to: 'icu-wing' },
      { id: 'h7', from: 'o2-a', to: 'or-suites' },
      { id: 'h8', from: 'o2-b', to: 'or-suites' },
      { id: 'h9', from: 'ats-a', to: 'mri-cryo' },
      { id: 'h10', from: 'ats-b', to: 'mri-cryo' },
    ],
  };

  const hospitalChanges: MaintenanceChange[] = [
    {
      id: 'seed-hosp-1',
      jiraKey: 'FAC-201',
      summary: 'Transfer Switch A Monthly Load-Bank Test',
      targetNodeIds: ['ats-a'],
      startTimeIso: utcAt(dayIso, 1, 0),
      endTimeIso: utcAt(dayIso, 3, 0),
      status: 'Scheduled',
      owner: 'Clinical Facilities Lead',
      riskTier: 'tier0',
      source: 'seed',
    },
    {
      id: 'seed-hosp-2',
      jiraKey: 'FAC-207',
      summary: 'O2 Reserve Manifold Regulator Replacement',
      targetNodeIds: ['o2-b'],
      startTimeIso: utcAt(dayIso, 2, 0),
      endTimeIso: utcAt(dayIso, 4, 0),
      status: 'Proposed',
      owner: 'Biomedical Gas Team',
      riskTier: 'tier0',
      source: 'seed',
    },
  ];

  // 3. Active-Active Cloud Payments & Settlement Topology
  const cloudTopology: TopologySpec = {
    id: 'fincore-active-active',
    name: 'FinCore Active-Active Payment Clearing',
    industry: 'Cloud SRE & Financial Infrastructure',
    description:
      'Dual-AZ ingress, Kafka event meshes, and ledger shards serving card authorization and SEPA clearing.',
    sourceNodeIds: ['az-east', 'az-west'],
    updatedAt: referenceIso,
    nodes: [
      { id: 'az-east', label: 'Ingress Region East', layer: 'utility', requiredPaths: 1, criticality: 'tier0' },
      { id: 'az-west', label: 'Ingress Region West', layer: 'utility', requiredPaths: 1, criticality: 'tier0' },
      { id: 'kafka-a', label: 'Kafka Event Mesh A', layer: 'power_cooling', requiredPaths: 1, criticality: 'tier0' },
      { id: 'kafka-b', label: 'Kafka Event Mesh B', layer: 'power_cooling', requiredPaths: 1, criticality: 'tier0' },
      { id: 'ledger-a', label: 'Ledger Shard Primary', layer: 'network', requiredPaths: 1, criticality: 'tier0' },
      { id: 'ledger-b', label: 'Ledger Shard Replica', layer: 'network', requiredPaths: 1, criticality: 'tier0' },
      { id: 'card-auth', label: 'Card Auth API (p99 <40ms)', layer: 'workload', requiredPaths: 2, criticality: 'tier0' },
      { id: 'sepa-clear', label: 'SEPA Settlement Engine', layer: 'workload', requiredPaths: 2, criticality: 'tier0' },
    ],
    edges: [
      { id: 'c1', from: 'az-east', to: 'kafka-a' },
      { id: 'c2', from: 'az-west', to: 'kafka-b' },
      { id: 'c3', from: 'kafka-a', to: 'ledger-a' },
      { id: 'c4', from: 'kafka-b', to: 'ledger-b' },
      { id: 'c5', from: 'ledger-a', to: 'card-auth' },
      { id: 'c6', from: 'ledger-b', to: 'card-auth' },
      { id: 'c7', from: 'ledger-a', to: 'sepa-clear' },
      { id: 'c8', from: 'ledger-b', to: 'sepa-clear' },
    ],
  };

  const cloudChanges: MaintenanceChange[] = [
    {
      id: 'seed-cloud-1',
      jiraKey: 'SRE-301',
      summary: 'Kafka Event Mesh A Broker Rolling Kernel Patch',
      targetNodeIds: ['kafka-a'],
      startTimeIso: utcAt(dayIso, 4, 0),
      endTimeIso: utcAt(dayIso, 6, 0),
      status: 'Scheduled',
      owner: 'Platform SRE',
      riskTier: 'tier0',
      source: 'seed',
    },
    {
      id: 'seed-cloud-2',
      jiraKey: 'SRE-305',
      summary: 'Ledger Shard Replica Vacuum & Storage Re-index',
      targetNodeIds: ['ledger-b'],
      startTimeIso: utcAt(dayIso, 5, 0),
      endTimeIso: utcAt(dayIso, 7, 0),
      status: 'Proposed',
      owner: 'Database Reliability',
      riskTier: 'tier0',
      source: 'seed',
    },
  ];

  return [
    {
      id: 'helios-dc4',
      label: 'AI Data Center (Helios-DC4)',
      industry: dcTopology.industry,
      tagline: 'UPS Bank A + Spine Switch B collide at 03:00-04:00 UTC',
      topology: dcTopology,
      changes: dcChanges,
    },
    {
      id: 'st-jude-trauma',
      label: 'Hospital Trauma Wing (ICU / O2)',
      industry: hospitalTopology.industry,
      tagline: 'Transfer Switch A + O2 Reserve Regulator collapse ICU N+1',
      topology: hospitalTopology,
      changes: hospitalChanges,
    },
    {
      id: 'fincore-active-active',
      label: 'Cloud Payments Active-Active',
      industry: cloudTopology.industry,
      tagline: 'Kafka Mesh A + Ledger Replica overlap drops Card Auth to N-0',
      topology: cloudTopology,
      changes: cloudChanges,
    },
  ];
}

export function getPresetById(presetId: string, referenceIso?: string): CutSetPreset {
  const presets = buildPresets(referenceIso);
  return presets.find((p) => p.id === presetId) ?? presets[0];
}
