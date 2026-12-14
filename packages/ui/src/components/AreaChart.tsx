'use client';

import * as m from 'motion/react-m';
import { useId, useLayoutEffect, useRef } from 'react';
import { tooltipLeft, useChartCursor } from '../lib/chart-cursor';
import { CHART_BG, CHART_FILL, CHART_STROKE, clampRatio, type ChartTone } from '../lib/chart-tones';
import { cn } from '../lib/cn';
import { DURATION, EASE, useReducedMotion } from '../lib/motion';
import { useMotionReady } from '../lib/motion-ready';
import { FOCUS_RING } from '../lib/styles';
import { useHydrated } from '../lib/use-hydrated';
import { ChartTooltip, pointText, type ChartPoint } from './ChartTooltip';

export interface AreaSeries {
  id: string;
  /** Heights as 0..1 of the chart's top value, oldest first (the caller scales its BigInts). */
  ratios: readonly number[];
  tone: ChartTone;
  /** Fill opacity of the area under the line (design: 0.16 and 0.22). */
  fillOpacity?: number;
}

/** An x-axis text at its data position (index into the series), not merely spread out. */
export interface AxisTick {
  index: number;
  label: string;
}

export interface AreaChartProps {
  /** Accessible description of what the picture shows. */
  label: string;
  series: readonly AreaSeries[];
  /** Axis texts from the top to the bottom, evenly spaced, each on a guide ("5 mln", …, "0"). */
  yLabels: readonly string[];
  /** A few x-axis texts spread evenly (use `xTicks` to pin them to data positions). */
  xLabels?: readonly string[];
  xTicks?: readonly AxisTick[];
  /**
   * The readout of every data position, oldest first. Given, the chart gets the hover layer: a
   * crosshair snapped to the nearest position, a dot per series, the tooltip, and the same on
   * keyboard focus (arrows, Home / End).
   */
  points?: readonly ChartPoint[];
  /** Hears the hovered / focused position (null when none), for a linked mark elsewhere. */
  onActiveChange?: (index: number | null) => void;
  height?: number;
  className?: string;
}

const W = 600;

function points(ratios: readonly number[], height: number): [number, number][] {
  const last = Math.max(ratios.length - 1, 1);
  return ratios.map((ratio, index) => [(index / last) * W, height - clampRatio(ratio) * height]);
}

function linePath(ratios: readonly number[], height: number): string {
  return points(ratios, height)
    .map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(' ');
}

/** Where position `index` of `count` sits across the plot, in percent. */
function percentAt(index: number, count: number): number {
  return count <= 1 ? 0 : (index / (count - 1)) * 100;
}

function XAxis({
  labels,
  ticks,
  count,
}: {
  labels: readonly string[];
  ticks?: readonly AxisTick[];
  count: number;
}) {
  const text = 'text-[10px] leading-3 font-semibold text-foreground-muted tabular-nums';
  if (!ticks) {
    return (
      <div aria-hidden="true" className={cn('flex justify-between', text)}>
        {labels.map((one, index) => (
          <span key={index}>{one}</span>
        ))}
      </div>
    );
  }
  return (
    <div aria-hidden="true" className={cn('relative h-3', text)}>
      {ticks.map((tick) => {
        const at = percentAt(tick.index, count);
        // The ends align inwards, so the first and the last text never hang off the plot.
        const shift = at <= 0 ? '0' : at >= 100 ? '-100%' : '-50%';
        return (
          <span
            key={tick.index}
            className="absolute top-0 whitespace-nowrap"
            style={{ left: `${at}%`, transform: `translateX(${shift})` }}
          >
            {tick.label}
          </span>
        );
      })}
    </div>
  );
}

/**
 * Line + area chart of the dashboard ("Aylanma va foyda", Admin.dc.html): a 600 x height SVG
 * stretched to the card, a guide per axis text, one translucent area and a 2px line per series.
 * The lines are revealed left to right on entry (none under reduced motion). The hover layer is
 * plain HTML over the SVG, so its dots stay round on the stretched plot.
 */
export function AreaChart({
  label,
  series,
  yLabels,
  xLabels = [],
  xTicks,
  points: readouts,
  onActiveChange,
  height = 180,
  className,
}: AreaChartProps) {
  const count = series.reduce((most, one) => Math.max(most, one.ratios.length), 0);
  const interactive = readouts !== undefined && readouts.length > 0;
  const cursor = useChartCursor(interactive ? count : 0, onActiveChange);
  const clipId = `area-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const ready = useMotionReady();
  const hydrated = useHydrated();
  const reduced = useReducedMotion();
  const entering = hydrated && !reduced;
  const guides = Math.max(yLabels.length, 2);
  const active = cursor.index;
  const point = active === null ? undefined : readouts?.[active];
  const at = active === null ? 0 : percentAt(active, count);
  // The readout is placed by its measured width, so it stays inside a narrow plot (a phone-wide
  // card): set on the box before paint, never through React state.
  const layer = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = tip.current;
    const plot = layer.current;
    if (box === null || plot === null) return;
    const width = plot.clientWidth;
    box.style.left = `${tooltipLeft((at / 100) * width, width, box.offsetWidth)}px`;
  }, [at, point]);
  return (
    <div className={cn('grid grid-cols-[40px_minmax(0,1fr)] gap-1.5', className)}>
      <div
        aria-hidden="true"
        className="flex flex-col justify-between pb-[18px] text-right text-[10px] leading-3 font-semibold text-foreground-muted tabular-nums"
      >
        {yLabels.map((text, index) => (
          <span key={index}>{text}</span>
        ))}
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="relative" style={{ height }}>
          <svg
            viewBox={`0 0 ${W} ${height}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={label}
            className="absolute inset-0 block size-full"
          >
            <defs>
              <clipPath id={clipId}>
                <m.rect
                  x="0"
                  y="0"
                  height={height}
                  initial={ready && entering ? { width: 0 } : false}
                  animate={{ width: W }}
                  transition={{ duration: reduced ? 0 : DURATION.slow, ease: EASE.out }}
                />
              </clipPath>
            </defs>
            {Array.from({ length: guides }, (_, index) => {
              const edge = index === 0 || index === guides - 1;
              const y = (index / (guides - 1)) * height;
              const drawn = index === 0 ? 0.5 : index === guides - 1 ? height - 0.5 : y;
              return (
                <line
                  key={index}
                  x1="0"
                  y1={drawn}
                  x2={W}
                  y2={drawn}
                  className="stroke-border"
                  strokeWidth="1"
                  strokeDasharray={edge ? undefined : '4 4'}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
            <g clipPath={`url(#${clipId})`}>
              {series.map((one) =>
                one.ratios.length > 0 ? (
                  <g key={one.id}>
                    <path
                      d={`${linePath(one.ratios, height)} L${W} ${height} L0 ${height} Z`}
                      className={CHART_FILL[one.tone]}
                      fillOpacity={one.fillOpacity ?? 0.16}
                    />
                    <path
                      d={linePath(one.ratios, height)}
                      fill="none"
                      className={CHART_STROKE[one.tone]}
                      strokeWidth="2"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                ) : null,
              )}
            </g>
          </svg>
          {interactive ? (
            <div
              ref={layer}
              role="group"
              tabIndex={0}
              aria-label={label}
              data-chart-hover=""
              onPointerMove={cursor.onPointerMove}
              onPointerLeave={cursor.onPointerLeave}
              onKeyDown={cursor.onKeyDown}
              onFocus={cursor.onFocus}
              onBlur={cursor.onBlur}
              className={cn(
                'absolute inset-0 cursor-crosshair touch-pan-y rounded-[4px]',
                FOCUS_RING,
              )}
            >
              {point ? (
                <>
                  <span
                    aria-hidden="true"
                    data-chart-crosshair=""
                    className="pointer-events-none absolute top-0 bottom-0 w-px -translate-x-1/2 bg-foreground-muted"
                    style={{ left: `${at}%` }}
                  />
                  {series.map((one) => {
                    const ratio = one.ratios[active ?? 0];
                    return ratio === undefined ? null : (
                      <span
                        key={one.id}
                        aria-hidden="true"
                        className={cn(
                          'pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card',
                          CHART_BG[one.tone],
                        )}
                        style={{ left: `${at}%`, top: `${(1 - clampRatio(ratio)) * 100}%` }}
                      />
                    );
                  })}
                  <ChartTooltip ref={tip} point={point} className="absolute top-1 left-0" />
                </>
              ) : null}
              <span role="status" className="sr-only">
                {point ? pointText(point) : ''}
              </span>
            </div>
          ) : null}
        </div>
        <XAxis labels={xLabels} ticks={xTicks} count={count} />
      </div>
    </div>
  );
}
