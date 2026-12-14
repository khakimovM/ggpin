import { TASHKENT_UTC_OFFSET_MINUTES } from '@repo/shared';
import { tashkentDayStart } from '../../lib/date-range';

// The period of the dashboard figures (docs/04 "Dashboard"): the API's own presets (today, 7 and
// 30 days) and `range` with `from` / `to`. "90 kun" and a hand-picked range are both sent as a
// `range` of whole Tashkent days, so their instants are fixed for the day and the query key does
// not change every render. Days are `YYYY-MM-DD` Tashkent calendar days (the date inputs' value).

export const DASHBOARD_PERIOD_IDS = ['today', 'week', 'month', 'quarter', 'range'] as const;
export type DashboardPeriodId = (typeof DASHBOARD_PERIOD_IDS)[number];

/** The period the dashboard opens with (owner, 2026-12-14: 30 days, not "today"). */
export const DEFAULT_DASHBOARD_PERIOD: DashboardPeriodId = 'month';

/** The API's limit of a range (docs/04: at most 366 days). */
export const MAX_RANGE_DAYS = 366;

const DAY_MS = 86_400_000;
const OFFSET_MS = TASHKENT_UTC_OFFSET_MINUTES * 60_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Calendar days a preset covers, today included. */
const PRESET_DAYS: Record<Exclude<DashboardPeriodId, 'range'>, number> = {
  today: 1,
  week: 7,
  month: 30,
  quarter: 90,
};

/** Today's Tashkent day as `YYYY-MM-DD`. */
export function tashkentToday(now: Date): string {
  return new Date(tashkentDayStart(now).getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

/** Whether `day` is a real calendar day (2026-02-30 is not). */
export function isDay(day: string): boolean {
  return DAY_RE.test(day) && new Date(dayMs(day)).toISOString().slice(0, 10) === day;
}

/** `day` moved by `days` calendar days. */
export function shiftDay(day: string, days: number): string {
  return new Date(dayMs(day) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Midnight in Tashkent at the start of `day`, as an ISO UTC instant. */
export function dayStartIso(day: string): string {
  return new Date(dayMs(day) - OFFSET_MS).toISOString();
}

/** Days from `from` to `to`, both included. */
export function daysBetween(from: string, to: string): number {
  return Math.round((dayMs(to) - dayMs(from)) / DAY_MS) + 1;
}

/** The first and the last day a preset covers, for the date inputs beside the pills. */
export function presetDays(
  period: Exclude<DashboardPeriodId, 'range'>,
  now: Date,
): { from: string; to: string } {
  const to = tashkentToday(now);
  return { from: shiftDay(to, 1 - PRESET_DAYS[period]), to };
}

export type RangeProblem = 'incomplete' | 'order' | 'future' | 'tooLong';

/** What is wrong with a hand-picked range, or null if the API will take it. */
export function rangeProblem(from: string, to: string, now: Date): RangeProblem | null {
  if (!isDay(from) || !isDay(to)) return 'incomplete';
  if (from > to) return 'order';
  if (to > tashkentToday(now)) return 'future';
  if (daysBetween(from, to) > MAX_RANGE_DAYS) return 'tooLong';
  return null;
}

/** The query of `GET /admin/dashboard`. */
// A type, not an interface: it is also a query-key params record (an index signature).
export type DashboardQuery = {
  period: 'today' | 'week' | 'month' | 'range';
  from?: string;
  to?: string;
};

export interface DashboardSelection {
  period: DashboardPeriodId;
  from: string;
  to: string;
}

/**
 * The API query of a selection, or null while the range is not valid (the screen says why). A
 * range runs from the first day's midnight to the midnight after the last day (`to` exclusive).
 */
export function dashboardQuery(selection: DashboardSelection, now: Date): DashboardQuery | null {
  const { period } = selection;
  if (period === 'today' || period === 'week' || period === 'month') return { period };
  const days =
    period === 'quarter' ? presetDays('quarter', now) : { from: selection.from, to: selection.to };
  if (rangeProblem(days.from, days.to, now) !== null) return null;
  return { period: 'range', from: dayStartIso(days.from), to: dayStartIso(shiftDay(days.to, 1)) };
}

/** The days a selection shows in the date inputs (a preset's own, or the typed range). */
export function selectionDays(
  selection: DashboardSelection,
  now: Date,
): { from: string; to: string } {
  return selection.period === 'range'
    ? { from: selection.from, to: selection.to }
    : presetDays(selection.period, now);
}
