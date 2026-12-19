import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeSchedule,
  computeWorkloadPaths,
  findSafeMaintenanceWindows,
  simulateOutage,
} from '../src/core/cutsetSolver';
import {
  buildCutSetAdfDescription,
  parseMaintenanceFromJiraIssue,
} from '../src/core/jiraMapper';
import { buildPresets, getPresetById } from '../src/core/presets';
import {
  parseTopologyFromConfluenceBody,
  renderTopologyToConfluenceStorage,
} from '../src/core/topologyParser';
import { TopologySpec } from '../src/core/types';

const FIXED_REF = '2026-12-19T12:00:00.000Z';

test('Menger vertex-splitting max-flow catches shared intermediate bottleneck', () => {
  // Two sources feed ONE shared hub, which splits to two links into workload.
  // Edge count into workload is 2, but vertex-disjoint paths = 1!
  const sharedBottleneckTopology: TopologySpec = {
    id: 'bottleneck-test',
    name: 'Shared Hub Test',
    industry: 'Test',
    description: 'Verifies vertex-disjoint path counting.',
    sourceNodeIds: ['s1', 's2'],
    updatedAt: FIXED_REF,
    nodes: [
      { id: 's1', label: 'Source 1', layer: 'utility', requiredPaths: 1, criticality: 'tier0' },
      { id: 's2', label: 'Source 2', layer: 'utility', requiredPaths: 1, criticality: 'tier0' },
      { id: 'hub', label: 'Single Shared Bus', layer: 'power_cooling', requiredPaths: 1, criticality: 'tier0' },
      { id: 'sw1', label: 'Switch 1', layer: 'network', requiredPaths: 1, criticality: 'tier0' },
      { id: 'sw2', label: 'Switch 2', layer: 'network', requiredPaths: 1, criticality: 'tier0' },
      { id: 'wl', label: 'Workload', layer: 'workload', requiredPaths: 2, criticality: 'tier0' },
    ],
    edges: [
      { id: 'e1', from: 's1', to: 'hub' },
      { id: 'e2', from: 's2', to: 'hub' },
      { id: 'e3', from: 'hub', to: 'sw1' },
      { id: 'e4', from: 'hub', to: 'sw2' },
      { id: 'e5', from: 'sw1', to: 'wl' },
      { id: 'e6', from: 'sw2', to: 'wl' },
    ],
  };

  const wl = sharedBottleneckTopology.nodes.find((n) => n.id === 'wl')!;
  const res = computeWorkloadPaths(sharedBottleneckTopology, wl, new Set());
  assert.equal(res.survivingPaths, 1);

  const sim = simulateOutage(sharedBottleneckTopology, []);
  assert.equal(sim.worstState, 'DEGRADED');
});

test('Helios-DC4 preset proves Individually Safe, Jointly Fatal N-0 blackout paradox', () => {
  const preset = getPresetById('helios-dc4', FIXED_REF);
  const simUpsA = simulateOutage(preset.topology, ['ups-a']);
  assert.equal(simUpsA.worstState, 'DEGRADED');
  assert.equal(simUpsA.disconnectedWorkloads.length, 0);

  const simSpineB = simulateOutage(preset.topology, ['spine-b']);
  assert.equal(simSpineB.worstState, 'DEGRADED');
  assert.equal(simSpineB.disconnectedWorkloads.length, 0);

  const simBoth = simulateOutage(preset.topology, ['ups-a', 'spine-b']);
  assert.equal(simBoth.worstState, 'BLACKOUT');
  assert.deepEqual(simBoth.disconnectedWorkloads.sort(), ['wl-gpu', 'wl-infer', 'wl-nvme']);

  const analysis = analyzeSchedule(preset.topology, preset.changes, FIXED_REF);
  assert.equal(analysis.verdict, 'BLACKOUT_CUTSET');
  assert.ok(analysis.overallScore < 60, `Expected low score under blackout, got ${analysis.overallScore}`);

  const blackout = analysis.collisions.find((c) => c.severity === 'BLACKOUT');
  assert.ok(blackout, 'Expected a BLACKOUT collision window');
  assert.equal(blackout.durationMinutes, 60);
  assert.equal(blackout.individuallySafeParadox, true);
  assert.deepEqual(blackout.cutSetJiraKeys.sort(), ['CHG-101', 'CHG-108']);
});

test('Boundary-touching windows [02:00-04:00) and [04:00-06:00) do not cause N-0 blackout', () => {
  const preset = getPresetById('helios-dc4', FIXED_REF);
  const nonOverlapping = preset.changes.map((c) => {
    if (c.jiraKey === 'CHG-108') {
      return {
        ...c,
        startTimeIso: '2026-12-20T04:00:00.000Z',
        endTimeIso: '2026-12-20T06:00:00.000Z',
      };
    }
    return c;
  });

  const analysis = analyzeSchedule(preset.topology, nonOverlapping, FIXED_REF);
  assert.equal(
    analysis.collisions.some((c) => c.severity === 'BLACKOUT'),
    false
  );
  assert.notEqual(analysis.verdict, 'BLACKOUT_CUTSET');
});

test('Completed changes are excluded from active collision checks', () => {
  const preset = getPresetById('helios-dc4', FIXED_REF);
  const completed = preset.changes.map((c) =>
    c.jiraKey === 'CHG-108' ? { ...c, status: 'Completed' as const } : c
  );

  const analysis = analyzeSchedule(preset.topology, completed, FIXED_REF);
  assert.equal(analysis.collisions.some((c) => c.severity === 'BLACKOUT'), false);
});

test('findSafeMaintenanceWindows resolves CHG-108 blackout cleanly', () => {
  const preset = getPresetById('helios-dc4', FIXED_REF);
  const candidates = findSafeMaintenanceWindows(preset.topology, preset.changes, 'CHG-108', {
    maxCandidates: 3,
  });

  assert.ok(candidates.length > 0, 'Expected at least one zero-blackout candidate');
  const best = candidates[0];
  const rescheduled = preset.changes.map((c) =>
    c.jiraKey === 'CHG-108'
      ? { ...c, startTimeIso: best.startTimeIso, endTimeIso: best.endTimeIso }
      : c
  );

  const after = analyzeSchedule(preset.topology, rescheduled, FIXED_REF);
  assert.equal(after.collisions.some((c) => c.severity === 'BLACKOUT'), false);
  assert.ok(after.overallScore > 75);
});

test('All built-in presets start with an active collision ready to demonstrate and solve', () => {
  const presets = buildPresets(FIXED_REF);
  assert.equal(presets.length, 3);
  for (const preset of presets) {
    const analysis = analyzeSchedule(preset.topology, preset.changes, FIXED_REF);
    assert.equal(analysis.verdict, 'BLACKOUT_CUTSET', `Preset ${preset.id} should trigger BLACKOUT_CUTSET`);
    const targetKey = preset.changes[1].jiraKey;
    const candidates = findSafeMaintenanceWindows(preset.topology, preset.changes, targetKey, {
      maxCandidates: 2,
    });
    assert.ok(candidates.length > 0, `Preset ${preset.id} must have resolvable windows for ${targetKey}`);
  }
});

test('Confluence storage round-trip and Jira ADF maintenance parser work reliably', () => {
  const preset = getPresetById('st-jude-trauma', FIXED_REF);
  const storageHtml = renderTopologyToConfluenceStorage(preset.topology);
  const parsedTopo = parseTopologyFromConfluenceBody(storageHtml, {
    id: '9911',
    title: 'Hospital Spec',
  });

  assert.ok(parsedTopo);
  assert.equal(parsedTopo.nodes.length, preset.topology.nodes.length);
  assert.equal(parsedTopo.edges.length, preset.topology.edges.length);
  assert.deepEqual(parsedTopo.sourceNodeIds, preset.topology.sourceNodeIds);

  const sample = preset.changes[0];
  const adf = buildCutSetAdfDescription(sample);
  const parsedChange = parseMaintenanceFromJiraIssue(
    {
      id: '1001',
      key: 'FAC-201',
      fields: {
        summary: sample.summary,
        description: adf,
        status: { name: 'Scheduled' },
        assignee: { displayName: 'Ada Lovelace' },
      },
    },
    preset.topology
  );

  assert.ok(parsedChange);
  assert.equal(parsedChange.jiraKey, 'FAC-201');
  assert.deepEqual(parsedChange.targetNodeIds, sample.targetNodeIds);
  assert.equal(parsedChange.startTimeIso, sample.startTimeIso);
  assert.equal(parsedChange.endTimeIso, sample.endTimeIso);
});

test('Minimal cut-set attribution prunes innocent bystander changes from overlapping windows', () => {
  const preset = getPresetById('helios-dc4', FIXED_REF);
  // Add an innocent bystander ticket CHG-999 touching ONLY sub-north (redundant with ups-a) during 03:00-04:00
  const withBystander = [
    ...preset.changes,
    {
      id: 'bystander',
      jiraKey: 'CHG-999',
      summary: 'Substation North Metering Check',
      targetNodeIds: ['sub-north'],
      startTimeIso: preset.changes[1].startTimeIso,
      endTimeIso: preset.changes[1].endTimeIso,
      status: 'Scheduled' as const,
      owner: 'Grid Ops',
      riskTier: 'tier1' as const,
      source: 'manual' as const,
    },
  ];

  const analysis = analyzeSchedule(preset.topology, withBystander, FIXED_REF);
  const blackout = analysis.collisions.find((c) => c.severity === 'BLACKOUT');
  assert.ok(blackout);
  // Minimal cut-set should contain at most 2 tickets (one from Train A and one from Train B), never 3!
  assert.equal(blackout.cutSetJiraKeys.length, 2);
  assert.ok(blackout.cutSetJiraKeys.includes('CHG-108'));
});

test('Empty schedules, invalid Jira inputs, and malformed Confluence pages degrade safely', () => {
  const preset = getPresetById('helios-dc4', FIXED_REF);
  const emptyAnalysis = analyzeSchedule(preset.topology, [], FIXED_REF);
  assert.equal(emptyAnalysis.verdict, 'SAFE_N_PLUS_1');
  assert.equal(emptyAnalysis.overallScore, 100);
  assert.equal(emptyAnalysis.collisions.length, 0);

  assert.equal(parseTopologyFromConfluenceBody('<p>No topology here</p>'), null);
  assert.equal(parseTopologyFromConfluenceBody('{bad json'), null);

  const invalidWindowIssue = parseMaintenanceFromJiraIssue(
    {
      id: '2',
      key: 'BAD-1',
      fields: {
        summary: 'Invalid window',
        description: 'CutSet-Nodes: ups-a\nCutSet-Window: 2026-12-20T05:00:00Z -> 2026-12-20T03:00:00Z',
      },
    },
    preset.topology
  );
  assert.equal(invalidWindowIssue, null);
});

