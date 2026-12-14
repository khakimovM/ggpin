'use client';

import * as m from 'motion/react-m';
import { useState } from 'react';
import { CHART_BG, clampRatio, type ChartTone } from '../lib/chart-tones';
import { cn } from '../lib/cn';
import { DURATION, EASE, useReducedMotion } from '../lib/motion';
import { useMotionReady } from '../lib/motion-ready';
import { FOCUS_RING } from '../lib/styles';
import { useHydrated } from '../lib/use-hydrated';
import { ChartTooltip, pointText, type ChartPoint } from './ChartTooltip';

export interface BarRow {
  id: string;
  label: string;
  /** Formatted figure on the right ("21 400 000 so‘m"). */
  value: string;
  /** Bar length as 0..1 of the longest bar (computed by the caller). */
  ratio: number;
  tone: ChartTone;
  /** The hover / focus readout of the bar (count, share, …); the row becomes focusable. */
  point?: ChartPoint;
}

export interface BarChartProps {
  label: string;
  rows: readonly BarRow[];
  className?: string;
}

/**
 * Horizontal bars of the dashboard ("To‘lov usullari bo‘yicha", Admin.dc.html): label and figure
 * on one line, a 10px rounded track under it. A list, so screen readers read every row. A row with
 * a `point` is its own hit target (dataviz: on bars the mark is the hit target): hover or focus
 * lifts its bar and shows the readout. Bars grow from the start on entry (not under reduced motion).
 */
export function BarChart({ label, rows, className }: BarChartProps) {
  const [active, setActive] = useState<string | null>(null);
  const ready = useMotionReady();
  const hydrated = useHydrated();
  const reduced = useReducedMotion();
  const entering = hydrated && !reduced;
  return (
    <ul aria-label={label} className={cn('m-0 flex list-none flex-col gap-3 p-0', className)}>
      {rows.map((row) => {
        const width = `${(clampRatio(row.ratio) * 100).toFixed(1)}%`;
        const shown = row.point !== undefined && active === row.id;
        return (
          <li
            key={row.id}
            tabIndex={row.point ? 0 : undefined}
            onPointerEnter={row.point ? () => setActive(row.id) : undefined}
            onPointerLeave={row.point ? () => setActive(null) : undefined}
            onFocus={row.point ? () => setActive(row.id) : undefined}
            onBlur={row.point ? () => setActive(null) : undefined}
            onKeyDown={
              row.point
                ? (event) => {
                    if (event.key === 'Escape') setActive(null);
                  }
                : undefined
            }
            className={cn(
              'relative flex flex-col gap-[5px] rounded-xs',
              row.point && 'cursor-default',
              row.point && FOCUS_RING,
            )}
          >
            <span className="flex justify-between gap-2 text-xs leading-4 font-bold tabular-nums">
              <span>{row.label}</span>
              <span className="text-foreground-secondary">{row.value}</span>
            </span>
            <span className="h-2.5 overflow-hidden rounded-[5px] bg-muted">
              <m.span
                className={cn(
                  'block h-full rounded-[5px] transition-[filter] duration-150',
                  CHART_BG[row.tone],
                  shown && 'brightness-110 saturate-150',
                )}
                initial={ready && entering ? { width: '0%' } : false}
                animate={{ width }}
                transition={{ duration: reduced ? 0 : DURATION.slow, ease: EASE.out }}
              />
            </span>
            {shown && row.point ? (
              <>
                <ChartTooltip point={row.point} className="absolute right-0 bottom-full mb-1.5" />
                <span role="status" className="sr-only">
                  {pointText(row.point)}
                </span>
              </>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
