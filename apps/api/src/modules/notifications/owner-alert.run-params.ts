import {
  BANK_FEED_SOURCES,
  RECONCILE_HISTORY_REASONS,
  RECONCILE_HISTORY_STATES,
  RECONCILE_MISMATCH_CODES,
  parseListenerDownRef,
} from '@repo/shared';
import { translate } from '../../common/i18n/translate';
import type { NotifySourcesRepository } from './notify-sources.repository';

// The owner alerts about the bank-feed runs (listener and nightly reconcile), split out of
// owner-alert.renderer.ts to keep it under the file limit (9B-M CR #8). Same rules: parameters read
// from the database by refId, ids and counts only; null = not renderable.

type Params = Record<string, string | number>;

const WHOLE = /^\d{1,9}$/;

/** Minutes since the last heartbeat; "?" when there is none (the listener never ran). */
// D-52: the worker puts the outage start in the refId (a stopped listener clears the heartbeat);
// the hour-only form of older jobs still reads the heartbeat.
export async function listenerParams(
  sources: Pick<NotifySourcesRepository, 'heartbeat'>,
  refId: string,
  now: Date,
): Promise<Params> {
  const since = parseListenerDownRef(refId);
  if (since !== null) return { minutes: minutesSince(since, now) };
  const raw = await sources.heartbeat();
  if (raw === null || !/^\d{1,15}$/.test(raw)) return { minutes: '?' };
  const minutes = Math.max(0, Math.floor((now.getTime() - Number(raw)) / 60_000));
  return { minutes };
}

// The latest run of the day (docs/05 §10): whole numbers, a known history state and the
// non-zero mismatch codes, in RECONCILE_MISMATCH_CODES order. Anything else: not renderable.
export async function reconcileParams(
  sources: Pick<NotifySourcesRepository, 'reconcileRun'>,
  day: string,
  locale: 'uz' | 'ru',
): Promise<Params | null> {
  const run = await sources.reconcileRun(day);
  const after: unknown = run?.after;
  if (typeof after !== 'object' || after === null) return null;
  const field = (name: string): unknown => (name in after ? Reflect.get(after, name) : undefined);
  const count = String(field('count'));
  const debits = String(field('debits'));
  const openReviews = String(field('openReviews'));
  const history = field('historyScan');
  const mismatches = field('mismatches');
  if (![count, debits, openReviews].every((n) => WHOLE.test(n))) return null;
  if (!RECONCILE_HISTORY_STATES.some((state) => state === history)) return null;
  if (typeof mismatches !== 'object' || mismatches === null) return null;
  const details: string[] = [];
  for (const code of RECONCILE_MISMATCH_CODES) {
    const n = String(Reflect.get(mismatches, code) ?? 0);
    if (!WHOLE.test(n)) return null;
    if (n !== '0') details.push(`${code}=${n}`);
  }
  // L-1: why each source's re-scan was not ok (older rows have none).
  details.push(...historyReasons(field('history')));
  return {
    count,
    debits,
    openReviews,
    history: translate(locale, `alerts.reconcileHistory.${String(history)}`),
    details: details.length === 0 ? '-' : details.join(', '),
  };
}

/**
 * `<source>=<reason>` per source whose re-scan has a reason. An unknown code (a worker deployed
 * before this API) is `<source>=?`: never the raw value, and never a lost mismatch alert.
 */
function historyReasons(history: unknown): string[] {
  if (typeof history !== 'object' || history === null) return [];
  const out: string[] = [];
  for (const source of BANK_FEED_SOURCES) {
    const entry: unknown = Reflect.get(history, source);
    const reason: unknown =
      typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'reason') : undefined;
    if (reason === undefined || reason === null) continue;
    const known = RECONCILE_HISTORY_REASONS.find((code) => code === reason);
    out.push(`${source}=${known ?? '?'}`);
  }
  return out;
}

function minutesSince(since: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
}
