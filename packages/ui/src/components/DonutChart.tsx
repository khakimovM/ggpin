'use client';

import * as m from 'motion/react-m';
import { useState } from 'react';
import { CHART_BG, CHART_STROKE, clampRatio, type ChartTone } from '../lib/chart-tones';
import { cn } from '../lib/cn';
import { DURATION, EASE, useReducedMotion } from '../lib/motion';
import { useMotionReady } from '../lib/motion-ready';
import { FOCUS_RING } from '../lib/styles';
import { useHydrated } from '../lib/use-hydrated';
import { ChartTooltip, pointText, type ChartPoint } from './ChartTooltip';

export interface DonutSlice {
  id: string;
  label: string;
  /** Share of the whole, 0..1 (computed by the caller from its own BigInt amounts). */
  ratio: number;
  /** Formatted share for the legend ("42%"). */
  share: string;
  tone: ChartTone;
  /** The hover / focus readout of the slice (orders, revenue); its legend row becomes focusable. */
  point?: ChartPoint;
}

export interface DonutChartProps {
  label: string;
  slices: readonly DonutSlice[];
  /** The figure in the hole ("1 284") and its caption ("buyurtma"). */
  total: string;
  totalCaption: string;
  className?: string;
}

const SIZE = 148;
const STROKE = 28;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * The product-share donut of the dashboard (Admin.dc.html): a 148px ring, 92px hole with the
 * total, and the legend beside it (swatch, name, share). Drawn as SVG arcs starting at 12 o'clock.
 * Hovering an arc or a legend row (or focusing the row) lifts that slice, dims the rest and shows
 * its readout; the arcs sweep in on entry (not under reduced motion).
 */
export function DonutChart({ label, slices, total, totalCaption, className }: DonutChartProps) {
  const [active, setActive] = useState<string | null>(null);
  const ready = useMotionReady();
  const hydrated = useHydrated();
  const reduced = useReducedMotion();
  const entering = hydrated && !reduced;
  // Where each arc starts: the running sum of the arcs before it (computed up front, not mutated in render).
  const lengths = slices.map((slice) => clampRatio(slice.ratio) * CIRCUMFERENCE);
  const starts = lengths.map((_, index) =>
    lengths.slice(0, index).reduce((sum, value) => sum + value, 0),
  );
  const current = slices.find((slice) => slice.id === active && slice.point !== undefined);
  const hover = (slice: DonutSlice) =>
    slice.point
      ? {
          onPointerEnter: () => setActive(slice.id),
          onPointerLeave: () => setActive(null),
        }
      : {};
  return (
    <div className={cn('relative flex items-center gap-4', className)}>
      <span className="relative grid size-[148px] flex-none place-items-center">
        <svg
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          role="img"
          aria-label={label}
          className="absolute inset-0 size-full -rotate-90"
        >
          <circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={STROKE}
            className="stroke-muted"
          />
          {slices.map((slice, index) => {
            const length = lengths[index] ?? 0;
            const dash = `${length} ${CIRCUMFERENCE - length}`;
            const start = -(starts[index] ?? 0);
            return (
              <m.circle
                key={slice.id}
                cx={SIZE / 2}
                cy={SIZE / 2}
                r={RADIUS}
                fill="none"
                strokeWidth={STROKE}
                strokeDashoffset={start}
                initial={ready && entering ? { strokeDasharray: `0 ${CIRCUMFERENCE}` } : false}
                animate={{ strokeDasharray: dash }}
                transition={{ duration: reduced ? 0 : DURATION.slow, ease: EASE.out }}
                className={cn(
                  CHART_STROKE[slice.tone],
                  'transition-opacity duration-150',
                  current && current.id !== slice.id && 'opacity-35',
                )}
                {...hover(slice)}
              />
            );
          })}
        </svg>
        <span className="pointer-events-none relative flex flex-col items-center justify-center">
          <span className="text-lg leading-[22px] font-extrabold tabular-nums">
            {current ? current.share : total}
          </span>
          <span className="max-w-[84px] truncate text-[10px] leading-3 font-semibold text-foreground-muted">
            {current ? current.label : totalCaption}
          </span>
        </span>
      </span>
      <ul className="m-0 flex min-w-0 flex-1 list-none flex-col gap-1.5 p-0">
        {slices.map((slice) => (
          <li
            key={slice.id}
            tabIndex={slice.point ? 0 : undefined}
            onFocus={slice.point ? () => setActive(slice.id) : undefined}
            onBlur={slice.point ? () => setActive(null) : undefined}
            onKeyDown={
              slice.point
                ? (event) => {
                    if (event.key === 'Escape') setActive(null);
                  }
                : undefined
            }
            {...hover(slice)}
            className={cn(
              'flex items-center gap-2 rounded-xs text-xs leading-4 font-semibold tabular-nums transition-opacity duration-150',
              slice.point && FOCUS_RING,
              current && current.id !== slice.id && 'opacity-50',
            )}
          >
            <span className={cn('size-[9px] flex-none rounded-[3px]', CHART_BG[slice.tone])} />
            <span className="min-w-0 flex-1 truncate text-foreground-secondary">{slice.label}</span>
            <span className="font-extrabold">{slice.share}</span>
          </li>
        ))}
      </ul>
      {current?.point ? (
        <>
          <ChartTooltip point={current.point} className="absolute top-full left-0 mt-1.5" />
          <span role="status" className="sr-only">
            {pointText(current.point)}
          </span>
        </>
      ) : null}
    </div>
  );
}
