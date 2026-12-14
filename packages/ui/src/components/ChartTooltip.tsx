import type { CSSProperties, Ref } from 'react';
import { CHART_BG, type ChartTone } from '../lib/chart-tones';
import { cn } from '../lib/cn';

export interface ChartTooltipRow {
  id: string;
  /** Series or category name ("Aylanma"). */
  label: string;
  /** The formatted value ("1 250 000 so‘m"); the caller formats money, never this component. */
  value: string;
  /** The series colour of the line key; none for a detail that is not a series (a source). */
  tone?: ChartTone;
}

/** What one data position reads as: a heading (the day, the time) and a row per series. */
export interface ChartPoint {
  title: string;
  rows: readonly ChartTooltipRow[];
}

export interface ChartTooltipProps {
  point: ChartPoint;
  className?: string;
  style?: CSSProperties;
  /** The box, for a chart that places it by its measured width. */
  ref?: Ref<HTMLDivElement>;
}

/** The text a screen reader hears for a point: "12.11 — Aylanma: 1 250 000 so‘m, Foyda: …". */
export function pointText(point: ChartPoint): string {
  const rows = point.rows.map((row) => `${row.label}: ${row.value}`).join(', ');
  return rows ? `${point.title} — ${rows}` : point.title;
}

/**
 * The hover / focus readout of every chart (dataviz: one tooltip, every series; the value leads
 * and is strong, the series name follows; a short line key, not a box). Purely visual: the chart
 * that shows it also writes `pointText` into a polite live region for keyboard users.
 */
export function ChartTooltip({ point, className, style, ref }: ChartTooltipProps) {
  return (
    <div
      ref={ref}
      aria-hidden="true"
      data-chart-tooltip=""
      style={style}
      className={cn(
        'pointer-events-none z-10 flex max-w-[260px] min-w-[150px] flex-col gap-1.5 rounded-sm border border-border bg-elevated px-2.5 py-2 text-xs leading-4 shadow-md',
        className,
      )}
    >
      <span className="font-semibold text-foreground-secondary tabular-nums">{point.title}</span>
      {point.rows.map((row) => (
        <span key={row.id} className="flex items-center gap-2">
          <span
            className={cn(
              'h-[3px] w-2.5 flex-none rounded-[2px]',
              row.tone === undefined ? 'bg-transparent' : CHART_BG[row.tone],
            )}
          />
          <span className="font-extrabold whitespace-nowrap text-foreground tabular-nums">
            {row.value}
          </span>
          <span className="min-w-0 truncate text-foreground-secondary">{row.label}</span>
        </span>
      ))}
    </div>
  );
}
