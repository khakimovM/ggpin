import { TASHKENT_UTC_OFFSET_MINUTES } from '@repo/shared';
import { tashkentDayStart } from '../modules/admin/dashboard/admin-dashboard-period';
import type { StatsPeriod } from '../modules/ops-stats/beta-stats.repository';
import { UsageError } from './commands/command';

// The period of `stats:beta`: `--days N` (the last N Tashkent calendar days, today included, up
// to now; as the dashboard presets) or `--from` + `--to`. A bare date is a whole Tashkent day:
// `--from` starts at its midnight, `--to` ENDS with it (inclusive day, so `--from 2026-12-01
// --to 2026-12-07` is seven days). An ISO instant with a zone (`Z` or `+05:00`) is taken as it
// is, `--to` exclusive. The default is the beta week: `--days 7`.

const DAY_MS = 86_400_000;
const OFFSET_MS = TASHKENT_UTC_OFFSET_MINUTES * 60_000;
export const STATS_DEFAULT_DAYS = 7;
export const STATS_MAX_DAYS = 400;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-](\d{2}):(\d{2}))$/;

export interface PeriodFlags {
  readonly days: string | undefined;
  readonly from: string | undefined;
  readonly to: string | undefined;
}

/** A real calendar day (round trip through Date.UTC: 2026-02-30 is refused, not rolled over). */
function realDay(y: number, m: number, d: number): boolean {
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

/** Midnight (Asia/Tashkent) of a calendar date, as a UTC instant; null when not a real date. */
function tashkentMidnight(value: string): Date | null {
  const match = DATE.exec(value);
  if (match === null) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return realDay(y, m, d) ? new Date(Date.UTC(y, m - 1, d) - OFFSET_MS) : null;
}

/**
 * An ISO instant with a zone, every field in range: a real day, hour 00-23 (T24:00 is refused,
 * though Date.parse would read it as the next midnight), minute and second 00-59, zone up to 14 h.
 */
function instant(value: string): number {
  const m = INSTANT.exec(value);
  if (m === null) return Number.NaN;
  const n = (i: number): number => Number(m[i] ?? '0');
  const ok =
    realDay(n(1), n(2), n(3)) && n(4) <= 23 && n(5) <= 59 && n(6) <= 59 && n(8) <= 14 && n(9) <= 59;
  return ok ? Date.parse(value) : Number.NaN;
}

function bound(value: string, name: 'from' | 'to'): Date {
  const midnight = tashkentMidnight(value);
  if (midnight !== null) {
    return name === 'to' ? new Date(midnight.getTime() + DAY_MS) : midnight;
  }
  const at = instant(value);
  if (Number.isNaN(at)) {
    throw new UsageError(`--${name}: YYYY-MM-DD or an ISO instant with a zone (…Z or …+05:00)`);
  }
  return new Date(at);
}

export function statsPeriod(flags: PeriodFlags, now: Date): StatsPeriod {
  const ranged = flags.from !== undefined || flags.to !== undefined;
  if (ranged && flags.days !== undefined) {
    throw new UsageError('give either --days or --from with --to, not both');
  }
  if (ranged) {
    if (flags.from === undefined || flags.to === undefined) {
      throw new UsageError('--from and --to go together');
    }
    const from = bound(flags.from, 'from');
    const to = bound(flags.to, 'to');
    if (from.getTime() >= to.getTime()) throw new UsageError('--from must be before --to');
    if (to.getTime() - from.getTime() > STATS_MAX_DAYS * DAY_MS) {
      throw new UsageError(`the period is longer than ${String(STATS_MAX_DAYS)} days`);
    }
    return { from, to };
  }
  const raw = flags.days ?? String(STATS_DEFAULT_DAYS);
  const days = /^\d{1,3}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!(days >= 1 && days <= STATS_MAX_DAYS)) {
    throw new UsageError(`--days: a whole number from 1 to ${String(STATS_MAX_DAYS)}`);
  }
  return { from: new Date(tashkentDayStart(now).getTime() - (days - 1) * DAY_MS), to: now };
}
