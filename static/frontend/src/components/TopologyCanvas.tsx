import React, { useMemo } from 'react';
import type {
  NodeLayer,
  OutageSimulationResult,
  TopologyNode,
  TopologySpec,
} from '../../../../src/core/types';

interface Props {
  topology: TopologySpec;
  simulation: OutageSimulationResult;
  maintenanceNodeIds: string[];
  faultInjectedNodeIds: string[];
  onToggleFaultNode: (nodeId: string) => void;
}

const LAYER_ORDER: NodeLayer[] = ['utility', 'power_cooling', 'network', 'workload'];
const LAYER_TITLES: Record<NodeLayer, string> = {
  utility: '1. UTILITY / INGRESS',
  power_cooling: '2. POWER & COOLING',
  network: '3. CORE FABRIC / BUS',
  workload: '4. TIER-0 WORKLOADS',
};

const SVG_W = 1040;
const SVG_H = 436;

export const TopologyCanvas: React.FC<Props> = ({
  topology,
  simulation,
  maintenanceNodeIds,
  faultInjectedNodeIds,
  onToggleFaultNode,
}) => {
  const maintSet = useMemo(() => new Set(maintenanceNodeIds), [maintenanceNodeIds]);
  const faultSet = useMemo(() => new Set(faultInjectedNodeIds), [faultInjectedNodeIds]);
  const offlineSet = useMemo(
    () => new Set([...maintenanceNodeIds, ...faultInjectedNodeIds]),
    [maintenanceNodeIds, faultInjectedNodeIds]
  );
  const survivingEdgeSet = useMemo(
    () => new Set(simulation.survivingEdgeIds),
    [simulation.survivingEdgeIds]
  );
  const workloadEvalMap = useMemo(() => {
    const map = new Map<string, OutageSimulationResult['workloadStates'][number]>();
    simulation.workloadStates.forEach((w) => map.set(w.nodeId, w));
    return map;
  }, [simulation.workloadStates]);

  const positioned = useMemo(() => {
    const byLayer = new Map<NodeLayer, TopologyNode[]>();
    LAYER_ORDER.forEach((l) => byLayer.set(l, []));
    topology.nodes.forEach((n) => {
      const arr = byLayer.get(n.layer) ?? [];
      arr.push(n);
      byLayer.set(n.layer, arr);
    });

    const activeLayers = LAYER_ORDER.filter((l) => (byLayer.get(l)?.length ?? 0) > 0);
    const coords = new Map<string, { x: number; y: number; node: TopologyNode }>();
    const padX = 128;
    const usableW = SVG_W - padX * 2;
    const layerXs = new Map<NodeLayer, number>();

    activeLayers.forEach((layer, idx) => {
      const x =
        activeLayers.length === 1
          ? SVG_W / 2
          : padX + (idx / (activeLayers.length - 1)) * usableW;
      layerXs.set(layer, x);

      const nodes = byLayer.get(layer) ?? [];
      const topPad = 98;
      const usableH = SVG_H - topPad - 40;
      nodes.forEach((node, nIdx) => {
        const y =
          nodes.length === 1
            ? topPad + usableH / 2
            : topPad + (nIdx / (nodes.length - 1)) * usableH;
        coords.set(node.id, { x, y, node });
      });
    });

    return { coords, activeLayers, layerXs };
  }, [topology.nodes]);

  const nodeWidth = 204;
  const nodeHeight = 58;
  const isBlackout = simulation.worstState === 'BLACKOUT';
  const isDegraded = simulation.worstState === 'DEGRADED';

  return (
    <div className={`canvas-wrap ${isBlackout ? 'canvas-blackout' : ''}`}>
      <svg
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        style={{ width: '100%', height: 'auto', display: 'block' }}
        role="img"
        aria-label="CutSet Infrastructure Topology Graph"
      >
        <defs>
          <pattern id="cutset-grid" width="24" height="24" patternUnits="userSpaceOnUse">
            <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(56, 189, 248, 0.045)" strokeWidth="1" />
          </pattern>
          <filter id="glow-emerald" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="2.8" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <filter id="glow-crimson" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="3.2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <marker id="arrow-live" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" fill="#10b981" />
          </marker>
          <marker id="arrow-amber" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" fill="#f59e0b" />
          </marker>
          <marker id="arrow-dead" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" fill="#475569" />
          </marker>
          <marker id="arrow-cut" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" fill="#f43f5e" />
          </marker>
        </defs>

        <rect width={SVG_W} height={SVG_H} fill="url(#cutset-grid)" />

        {/* Live status watermark pill in dedicated top row */}
        <g transform="translate(14, 7)">
          <rect
            width="258"
            height="24"
            rx="12"
            fill={
              isBlackout
                ? 'rgba(244, 63, 94, 0.22)'
                : isDegraded
                  ? 'rgba(245, 158, 11, 0.18)'
                  : 'rgba(16, 185, 129, 0.18)'
            }
            stroke={isBlackout ? '#f43f5e' : isDegraded ? '#f59e0b' : '#10b981'}
            strokeWidth="1"
          />
          <circle
            cx="15"
            cy="12"
            r="4"
            fill={isBlackout ? '#fb7185' : isDegraded ? '#fbbf24' : '#34d399'}
          />
          <text
            x="27"
            y="16"
            fill={isBlackout ? '#fecdd3' : isDegraded ? '#fde68a' : '#a7f3d0'}
            fontSize="10.5"
            fontWeight="800"
            fontFamily="monospace"
          >
            {isBlackout
              ? 'N-0 BLACKOUT CUT-SET ACTIVE'
              : isDegraded
                ? 'N+0 ZERO MARGIN (SINGLE PATH)'
                : 'N+1 REDUNDANCY VERIFIED'}
          </text>
        </g>

        {/* Layer column headers */}
        {positioned.activeLayers.map((layer) => {
          const x = positioned.layerXs.get(layer) ?? 0;
          return (
            <g key={layer}>
              <line
                x1={x}
                y1={62}
                x2={x}
                y2={SVG_H - 12}
                stroke="#182742"
                strokeDasharray="3 5"
              />
              <rect
                x={x - 78}
                y={38}
                width={156}
                height={22}
                rx={6}
                fill="#0d172c"
                stroke="#22355a"
              />
              <text
                x={x}
                y={53}
                textAnchor="middle"
                fill="#cbd5e1"
                fontSize="10"
                fontWeight="700"
                letterSpacing="0.04em"
              >
                {LAYER_TITLES[layer]}
              </text>
            </g>
          );
        })}

        {/* Directed edges + live animated flow particles */}
        {topology.edges.map((edge, idx) => {
          const src = positioned.coords.get(edge.from);
          const dst = positioned.coords.get(edge.to);
          if (!src || !dst) return null;

          const x1 = src.x + nodeWidth / 2;
          const y1 = src.y;
          const x2 = dst.x - nodeWidth / 2;
          const y2 = dst.y;
          const cx = (x1 + x2) / 2;
          const d = `M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`;

          const isSeveredEndpoint = offlineSet.has(edge.from) || offlineSet.has(edge.to);
          const isFlowAlive = survivingEdgeSet.has(edge.id) && !isSeveredEndpoint;
          const dstWorkload = workloadEvalMap.get(edge.to);
          const leadsToBlackout = dstWorkload?.state === 'BLACKOUT';
          const isDegradedPath = isFlowAlive && (isDegraded || dstWorkload?.state === 'DEGRADED');

          let stroke = '#334155';
          let strokeWidth = 1.6;
          let markerEnd = 'url(#arrow-dead)';
          let className = '';

          if (isFlowAlive) {
            stroke = isDegradedPath ? '#f59e0b' : '#10b981';
            strokeWidth = 2.8;
            markerEnd = isDegradedPath ? 'url(#arrow-amber)' : 'url(#arrow-live)';
          } else if (isSeveredEndpoint || leadsToBlackout) {
            stroke = '#f43f5e';
            strokeWidth = 2.2;
            markerEnd = 'url(#arrow-cut)';
            className = 'edge-pulse';
          }

          const midX = (x1 + x2) / 2;
          const midY = (y1 + y2) / 2;

          return (
            <g key={edge.id}>
              <path
                d={d}
                fill="none"
                stroke={stroke}
                strokeWidth={strokeWidth}
                markerEnd={markerEnd}
                className={className}
                filter={isFlowAlive ? 'url(#glow-emerald)' : isSeveredEndpoint ? 'url(#glow-crimson)' : undefined}
                opacity={isFlowAlive ? 0.96 : isSeveredEndpoint || leadsToBlackout ? 0.9 : 0.35}
              />
              {isFlowAlive && (
                <circle
                  r="3.6"
                  fill={isDegradedPath ? '#fde047' : '#6ee7b7'}
                  filter="url(#glow-emerald)"
                >
                  <animateMotion
                    dur={`${1.7 + (idx % 3) * 0.25}s`}
                    repeatCount="indefinite"
                    path={d}
                  />
                </circle>
              )}
              {isSeveredEndpoint && (
                <g transform={`translate(${midX}, ${midY})`}>
                  <circle r="8.5" fill="#2b0c18" stroke="#f43f5e" strokeWidth="1.4" />
                  <path d="M -3.5 -3.5 L 3.5 3.5 M 3.5 -3.5 L -3.5 3.5" stroke="#fda4af" strokeWidth="1.8" strokeLinecap="round" />
                </g>
              )}
            </g>
          );
        })}

        {/* Nodes */}
        {Array.from(positioned.coords.values()).map(({ x, y, node }) => {
          const isMaint = maintSet.has(node.id);
          const isFault = faultSet.has(node.id);
          const isOffline = offlineSet.has(node.id);
          const wlEval = workloadEvalMap.get(node.id);

          let fill = '#0f182e';
          let stroke = '#2c426d';
          let statusColor = '#10b981';
          let subLabel = node.id;

          if (node.layer === 'workload' && wlEval) {
            if (wlEval.state === 'BLACKOUT') {
              fill = '#2c0b18';
              stroke = '#f43f5e';
              statusColor = '#f43f5e';
              subLabel = `0/${wlEval.requiredPaths} PATHS · BLACKOUT`;
            } else if (wlEval.state === 'DEGRADED') {
              fill = '#271b07';
              stroke = '#f59e0b';
              statusColor = '#f59e0b';
              subLabel = `${wlEval.survivingPaths}/${wlEval.requiredPaths} PATHS · N+0 MARGIN`;
            } else {
              fill = '#08241d';
              stroke = '#10b981';
              statusColor = '#10b981';
              subLabel = `${wlEval.survivingPaths}/${wlEval.requiredPaths} PATHS · N+1 SAFE`;
            }
          } else if (isFault) {
            fill = '#2e0d1b';
            stroke = '#f43f5e';
            statusColor = '#f43f5e';
            subLabel = `${node.id} · FAULT INJECTED`;
          } else if (isMaint) {
            fill = '#271b07';
            stroke = '#f59e0b';
            statusColor = '#f59e0b';
            subLabel = `${node.id} · IN MAINTENANCE`;
          }

          const clickable = node.layer !== 'workload';
          const shortTitle = node.label.length > 25 ? `${node.label.slice(0, 24)}…` : node.label;

          return (
            <g
              key={node.id}
              transform={`translate(${x - nodeWidth / 2}, ${y - nodeHeight / 2})`}
              onClick={() => clickable && onToggleFaultNode(node.id)}
              style={{ cursor: clickable ? 'pointer' : 'default' }}
            >
              <title>
                {clickable
                  ? `${node.label} (${node.id}) — Click to toggle unplanned fault injection`
                  : `${node.label} — ${subLabel}`}
              </title>
              <rect
                width={nodeWidth}
                height={nodeHeight}
                rx={10}
                fill={fill}
                stroke={stroke}
                strokeWidth={isOffline || wlEval?.state === 'BLACKOUT' ? 2.2 : 1.5}
                filter={wlEval?.state === 'BLACKOUT' || isFault ? 'url(#glow-crimson)' : undefined}
              />
              <circle cx={15} cy={20} r={4.5} fill={statusColor} />
              <text x={27} y={23} fill="#f8fafc" fontSize="11.5" fontWeight="700">
                {shortTitle}
              </text>
              <text
                x={15}
                y={43}
                fill={isOffline || wlEval?.state !== 'PROTECTED' ? statusColor : '#94a3b8'}
                fontSize="10"
                fontWeight="700"
                fontFamily="monospace"
              >
                {subLabel}
              </text>

              {/* Path redundancy mini bars on workload cards */}
              {node.layer === 'workload' && wlEval && (
                <g transform={`translate(${nodeWidth - 34}, 12)`}>
                  {Array.from({ length: wlEval.requiredPaths }).map((_, i) => (
                    <rect
                      key={i}
                      x={i * 11}
                      y={0}
                      width={8}
                      height={14}
                      rx={2}
                      fill={
                        i < wlEval.survivingPaths
                          ? wlEval.state === 'PROTECTED'
                            ? '#10b981'
                            : '#f59e0b'
                          : '#3f1522'
                      }
                      stroke={i < wlEval.survivingPaths ? 'none' : '#f43f5e'}
                      strokeWidth="0.8"
                    />
                  ))}
                </g>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};
