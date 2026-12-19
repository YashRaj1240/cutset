import React, { useMemo } from 'react';
import type { MaintenanceChange, ScheduleAnalysis } from '../../../../src/core/types';

interface Props {
  changes: MaintenanceChange[];
  analysis: ScheduleAnalysis;
  playheadMs: number;
  isPlaying: boolean;
  onChangePlayhead: (ms: number) => void;
  onTogglePlay: () => void;
  onJumpToBlackout: () => void;
  onSelectChange?: (jiraKey: string) => void;
}

function fmtUtc(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const mon = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  const day = d.getUTCDate();
  return `${mon} ${day} · ${hh}:${mm} UTC`;
}

function fmtHour(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, '0')}:00Z`;
}

export const TimelineScrubber: React.FC<Props> = ({
  changes,
  analysis,
  playheadMs,
  isPlaying,
  onChangePlayhead,
  onTogglePlay,
  onJumpToBlackout,
  onSelectChange,
}) => {
  const activeChanges = useMemo(
    () =>
      changes
        .filter((c) => c.status !== 'Completed')
        .sort((a, b) => Date.parse(a.startTimeIso) - Date.parse(b.startTimeIso)),
    [changes]
  );

  const bounds = useMemo(() => {
    if (activeChanges.length === 0) {
      const now = Date.now();
      return { minMs: now, maxMs: now + 12 * 3_600_000 };
    }
    const starts = activeChanges.map((c) => Date.parse(c.startTimeIso));
    const ends = activeChanges.map((c) => Date.parse(c.endTimeIso));
    const min = Math.min(...starts) - 60 * 60_000;
    const max = Math.max(...ends) + 60 * 60_000;
    return { minMs: min, maxMs: Math.max(max, min + 3_600_000) };
  }, [activeChanges]);

  const span = bounds.maxMs - bounds.minMs;
  const pct = (ms: number) => Math.max(0, Math.min(100, ((ms - bounds.minMs) / span) * 100));

  const ticks = useMemo(() => {
    const out: number[] = [];
    const step = span > 18 * 3_600_000 ? 4 * 3_600_000 : 2 * 3_600_000;
    const first = Math.ceil(bounds.minMs / step) * step;
    for (let t = first; t <= bounds.maxMs; t += step) {
      out.push(t);
    }
    return out;
  }, [bounds.minMs, bounds.maxMs, span]);

  const collidingKeys = useMemo(() => {
    const s = new Set<string>();
    analysis.collisions
      .filter((col) => col.severity === 'BLACKOUT')
      .forEach((col) => col.cutSetJiraKeys.forEach((k) => s.add(k)));
    return s;
  }, [analysis.collisions]);

  const hasBlackout = analysis.collisions.some((c) => c.severity === 'BLACKOUT');

  const activeAtPlayhead = useMemo(
    () =>
      activeChanges.filter(
        (c) => Date.parse(c.startTimeIso) <= playheadMs && Date.parse(c.endTimeIso) > playheadMs
      ),
    [activeChanges, playheadMs]
  );

  return (
    <div className="scrubber-panel">
      <div className="scrubber-controls">
        <div>
          <div className="time-readout">
            ⏱ {fmtUtc(playheadMs)}{' '}
            <span style={{ color: '#94a3b8', fontWeight: 500, fontSize: 12 }}>
              ({activeAtPlayhead.length} maintenance {activeAtPlayhead.length === 1 ? 'window' : 'windows'} active)
            </span>
          </div>
        </div>

        <div className="toolbar">
          <button type="button" className="btn" onClick={onTogglePlay}>
            {isPlaying ? '⏸ Pause Sweep' : '▶ Play 24h Sweep'}
          </button>
          {hasBlackout && (
            <button type="button" className="btn btn-crimson" onClick={onJumpToBlackout}>
              ⚡ Jump to Blackout
            </button>
          )}
        </div>
      </div>

      <input
        type="range"
        className="range-slider"
        min={bounds.minMs}
        max={bounds.maxMs}
        step={5 * 60_000}
        value={Math.max(bounds.minMs, Math.min(bounds.maxMs, playheadMs))}
        onChange={(e) => onChangePlayhead(Number(e.target.value))}
        aria-label="Maintenance schedule time scrubber"
      />

      {/* UTC Tick ruler */}
      <div className="gantt-ruler">
        <div />
        <div className="gantt-ruler-track">
          {ticks.map((t) => (
            <span key={t} className="gantt-tick" style={{ left: `${pct(t)}%` }}>
              {fmtHour(t)}
            </span>
          ))}
        </div>
      </div>

      <div className="gantt-wrap">
        {activeChanges.map((ch) => {
          const left = pct(Date.parse(ch.startTimeIso));
          const right = pct(Date.parse(ch.endTimeIso));
          const width = Math.max(2, right - left);
          const isBlackoutOwner = collidingKeys.has(ch.jiraKey);
          const isActiveNow =
            Date.parse(ch.startTimeIso) <= playheadMs && Date.parse(ch.endTimeIso) > playheadMs;

          return (
            <div key={ch.id} className="gantt-row">
              <div
                className="gantt-label"
                title={`${ch.jiraKey}: ${ch.summary}`}
                style={{ cursor: onSelectChange ? 'pointer' : 'default' }}
                onClick={() => onSelectChange?.(ch.jiraKey)}
              >
                {isBlackoutOwner ? '🔴 ' : '🟢 '}
                {ch.jiraKey}
              </div>
              <div className="gantt-track">
                {analysis.collisions.map((col) => {
                  const cl = pct(Date.parse(col.startIso));
                  const cr = pct(Date.parse(col.endIso));
                  return (
                    <div
                      key={col.id}
                      style={{
                        position: 'absolute',
                        left: `${cl}%`,
                        width: `${Math.max(1, cr - cl)}%`,
                        top: 0,
                        bottom: 0,
                        background:
                          col.severity === 'BLACKOUT'
                            ? 'rgba(244, 63, 94, 0.25)'
                            : 'rgba(245, 158, 11, 0.14)',
                        borderLeft: col.severity === 'BLACKOUT' ? '1px dashed rgba(244,63,94,0.6)' : 'none',
                        borderRight: col.severity === 'BLACKOUT' ? '1px dashed rgba(244,63,94,0.6)' : 'none',
                        pointerEvents: 'none',
                      }}
                    />
                  );
                })}
                <div
                  className="gantt-bar"
                  style={{
                    left: `${left}%`,
                    width: `${width}%`,
                    background: isBlackoutOwner
                      ? 'linear-gradient(90deg, #e11d48, #f43f5e)'
                      : 'linear-gradient(90deg, #0284c7, #2563eb)',
                    outline: isActiveNow ? '1.5px solid #fde047' : 'none',
                  }}
                  title={`${ch.jiraKey} (${ch.targetNodeIds.join(', ')})`}
                >
                  {ch.targetNodeIds.join(', ')}
                </div>
                <div className="gantt-playhead" style={{ left: `${pct(playheadMs)}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
