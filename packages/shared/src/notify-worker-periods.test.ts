import { describe, expect, it } from 'vitest';
import {
  EPISODE_HOUR_MS,
  EPISODE_PERIOD_MS,
  DAILY_EPISODE_SCOPES,
  alertRef,
  periodFreshness,
  periodIsCurrent,
  workerRefCurrent,
  workerRefMatch,
  type NotifyJob,
  type OwnerAlertKind,
} from './index';

// P11-S6 SA M-1r (b), round 4: a worker refId that names a clock period (a bank-feed alert's hour,
// an episode of the reconciler) is rendered only while that period is the current one, the one
// before or the one after, on the api's clock. The bank-feed refs are built by the producers' own
// alertRef here; the worker's episode refs are checked against the same rule in the worker
// (common/__tests__/episode-ref-current.spec.ts). Synthetic cuid2-shaped ids.
const NOW = Date.parse('2030-03-01T10:20:00.000Z');
const HOUR = EPISODE_HOUR_MS;
const DAY = EPISODE_PERIOD_MS.abandoned;
const ORDER = 'ordera1b2c3d4e5f6g7h8i9';
const TRANSFER = 'transfera1b2c3d4e5f6g7h8';

const alert = (name: OwnerAlertKind, refId: string): NotifyJob => ({
  kind: 'OWNER_ALERT',
  alert: name,
  refId,
});

function current(job: NotifyJob, nowMs = NOW): boolean {
  const match = workerRefMatch(job);
  if (match === null) throw new Error(`no match: ${job.refId}`);
  return workerRefCurrent(match, nowMs);
}

describe('periodIsCurrent', () => {
  it('the current period, the one before and the one after; nothing else', () => {
    const cur = Math.floor(NOW / HOUR);
    expect([cur - 1, cur, cur + 1].map((p) => periodIsCurrent(p, HOUR, NOW))).toEqual([
      true,
      true,
      true,
    ]);
    expect(periodIsCurrent(cur - 2, HOUR, NOW)).toBe(false);
    expect(periodIsCurrent(cur + 2, HOUR, NOW)).toBe(false);
    expect(periodIsCurrent(Number.MAX_SAFE_INTEGER + 2, HOUR, NOW)).toBe(false);
  });

  // SA L-3 (round 5): only the past goes stale; a period two or more ahead is refused.
  it('periodFreshness: older is stale, ahead by two or more (or no number) is future', () => {
    const cur = Math.floor(NOW / HOUR);
    expect(periodFreshness(cur - 1, HOUR, NOW)).toBe('current');
    expect(periodFreshness(cur + 1, HOUR, NOW)).toBe('current');
    expect(periodFreshness(cur - 2, HOUR, NOW)).toBe('stale');
    expect(periodFreshness(0, HOUR, NOW)).toBe('stale');
    expect(periodFreshness(cur + 2, HOUR, NOW)).toBe('future');
    expect(periodFreshness(cur + 10_000, HOUR, NOW)).toBe('future');
    expect(periodFreshness(Number.MAX_SAFE_INTEGER + 2, HOUR, NOW)).toBe('future');
    expect(periodFreshness(Number.NaN, HOUR, NOW)).toBe('future');
  });
});

describe('bank-feed refs built by alertRef', () => {
  const at = (offsetMs: number) => new Date(NOW + offsetMs);
  const builders: readonly [OwnerAlertKind, (d: Date) => string][] = [
    ['foreignChat', (d) => alertRef.foreignChat('HUMO_BOT', d)],
    ['listenerDown', (d) => alertRef.listenerDown(new Date(NOW - 5 * HOUR), d)],
    ['listenerStopped', (d) => alertRef.listenerStopped('REVOKED', d)],
    ['bankChatAnomaly', (d) => alertRef.bankChatAnomaly('UZCARD_BOT', 'OUTGOING', d)],
    ['accountBound', (d) => alertRef.accountBound(d)],
    ['authorizationsBaseline', (d) => String(Math.floor(d.getTime() / HOUR))],
  ];

  it.each(builders)('%s: current from an hour back to an hour ahead', (name, build) => {
    for (const offset of [-HOUR, 0, HOUR])
      expect(current(alert(name, build(at(offset))))).toBe(true);
  });

  it.each(builders)('%s: two hours back or ahead is not current', (name, build) => {
    expect(current(alert(name, build(at(-2 * HOUR))))).toBe(false);
    expect(current(alert(name, build(at(2 * HOUR))))).toBe(false);
  });
});

describe('episode refs (the shapes the worker builds, `<subject>_<scope>_<period>`)', () => {
  const hour = Math.floor(NOW / HOUR);
  const day = Math.floor(NOW / DAY);

  it.each<[OwnerAlertKind, (p: number) => string, number]>([
    ['needsReview', (p) => `${ORDER}_lock_${String(p)}`, hour],
    ['needsReview', (p) => `${ORDER}_abandoned_${String(p)}`, day],
    ['reconcileGuardRefused', (p) => `${ORDER}_review_${String(p)}`, hour],
    ['reconcileGuardRefused', (p) => `${ORDER}_ton_${String(p)}`, hour],
    ['reconcileGuardRefused', (p) => `${ORDER}_held_${String(p)}`, hour],
    ['reconcileGuardRefused', (p) => `${ORDER}_heldlate_${String(p)}`, day],
    ['reconcileGuardRefused', (p) => `${ORDER}_heldlive_${String(p)}`, day],
    ['tonConsumedUnmatched', (p) => `${TRANSFER}_cu_${String(p)}`, hour],
    ['fragmentAdapterDown', (p) => `SHAPE_${String(p)}`, day],
    ['fragmentAdapterDown', (p) => `PAYEE_${String(p)}`, day],
  ])('%s %#: ± 1 period is current, ± 2 is not', (name, ref, cur) => {
    for (const p of [cur - 1, cur, cur + 1]) expect(current(alert(name, ref(p)))).toBe(true);
    expect(current(alert(name, ref(cur - 2)))).toBe(false);
    expect(current(alert(name, ref(cur + 2)))).toBe(false);
  });

  it('the daily scopes are exactly abandoned, heldlate and heldlive', () => {
    expect([...DAILY_EPISODE_SCOPES].sort()).toEqual(['abandoned', 'heldlate', 'heldlive']);
  });

  it('a ref without a period is not checked for one (plain ids, `_abandoned`, `_wb_<n>`)', () => {
    expect(current(alert('needsReview', ORDER))).toBe(true);
    expect(current(alert('needsReview', `${ORDER}_abandoned`))).toBe(true);
    expect(current(alert('tonWalletBlocked', `${TRANSFER}_wb_3`))).toBe(true);
    expect(current(alert('tonConsumedUnmatched', TRANSFER))).toBe(true);
    // A review alert (cardLimit, owner 2026-11-29) is a plain row id: no period to check.
    expect(current(alert('cardLimit', ORDER))).toBe(true);
  });
});
