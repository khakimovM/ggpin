import type { AdminFxRate } from '@repo/shared';
import type { AreaSeries, AxisTick, ChartPoint } from '@repo/ui';
import { axisTicks } from '../../lib/chart-ticks';
import { formatDate, formatDateTime, formatShortDate, formatTime, ratioOf } from '../../lib/format';
import { scaledRate } from './pricing-model';

// The "Kurs manbalari" line. Rates are decimal strings; the chart works on integers of millionths
// (`scaledRate`), never on floats, and only the dimensionless heights become Numbers.

const FRACTION_DIGITS = 6;
const UNIT = 10n ** BigInt(FRACTION_DIGITS);

/** The axis step: the smallest 1, 2 or 5 x 10^n millionths at or above `raw`. */
export function niceRateStep(raw: bigint): bigint {
  if (raw <= 1n) return 1n;
  let step = 1n;
  while (step * 10n < raw) step *= 10n;
  for (const factor of [1n, 2n, 5n]) {
    if (step * factor >= raw) return step * factor;
  }
  return step * 10n;
}

/** A scaled rate as an axis text with just the fraction digits its step needs: "0.775", "12650". */
export function rateTick(value: bigint, step: bigint): string {
  let digits = FRACTION_DIGITS;
  let rest = step;
  while (digits > 0 && rest % 10n === 0n) {
    rest /= 10n;
    digits -= 1;
  }
  const whole = value / UNIT;
  if (digits === 0) return whole.toString();
  const fraction = (value % UNIT).toString().padStart(FRACTION_DIGITS, '0').slice(0, digits);
  return `${whole}.${fraction}`;
}

export interface RateChart {
  series: AreaSeries[];
  /** Axis texts top to bottom, one per guide, each exactly the rate its guide stands for. */
  yLabels: string[];
  xTicks: AxisTick[];
  points: ChartPoint[];
}

export interface RateText {
  rate: string;
  source: string;
}

/**
 * The rates of one page, oldest first, on a nice scale: the axis runs from the step below the
 * lowest rate to the step above the highest (about four steps of 1 / 2 / 5 x 10^n), so every text
 * sits on its guide and the line between them (R-4). A flat series gets one step either side.
 * The x texts are times when the page is one day, day and time otherwise.
 */
export function rateChart(rows: readonly AdminFxRate[], text: RateText): RateChart {
  const ordered = [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const values = ordered.map((row) => scaledRate(row.rate));
  const first = values[0] ?? 0n;
  const min = values.reduce((a, b) => (b < a ? b : a), first);
  const max = values.reduce((a, b) => (b > a ? b : a), first);
  const span = max - min;
  const step = niceRateStep(span === 0n ? max / 1000n : (span + 3n) / 4n);
  let low = (min / step) * step;
  let high = ((max + step - 1n) / step) * step;
  if (high === low) {
    low = low >= step ? low - step : 0n;
    high += step;
  }
  const guides = Number((high - low) / step) + 1;
  const firstDay = ordered[0] ? formatDate(ordered[0].createdAt) : '';
  const oneDay = ordered.every((row) => formatDate(row.createdAt) === firstDay);
  const clock = (iso: string) => formatTime(iso).slice(0, 5);
  const xTexts = ordered.map((row) =>
    oneDay ? clock(row.createdAt) : `${formatShortDate(row.createdAt)} ${clock(row.createdAt)}`,
  );
  return {
    series: [
      {
        id: 'rate',
        ratios: values.map((value) => ratioOf(value - low, high - low)),
        tone: 1,
        fillOpacity: 0.12,
      },
    ],
    yLabels: Array.from({ length: guides }, (_, index) =>
      rateTick(high - BigInt(index) * step, step),
    ),
    xTicks: axisTicks(xTexts, oneDay ? 6 : 4),
    points: ordered.map((row) => ({
      title: formatDateTime(row.createdAt),
      rows: [
        { id: 'rate', label: text.rate, value: row.rate, tone: 1 },
        { id: 'source', label: text.source, value: row.source },
      ],
    })),
  };
}
