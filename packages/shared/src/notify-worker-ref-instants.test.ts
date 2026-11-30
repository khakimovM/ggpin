import { describe, expect, it } from 'vitest';
import {
  WORKER_REF_INSTANT_MAX_AGE_MS,
  alertRef,
  tashkentDayKey,
  workerRefFreshness,
  workerRefMatch,
  type NotifyJob,
  type OwnerAlertKind,
} from './index';

// P11-S6 round 5, item 7: the clock parts of row-less worker refs beyond the hour. A reconcile* ref
// names a Tashkent day (yyyymmdd): today in Tashkent ± 1 is current, older is stale, later or not
// a real date is refused. listenerDown's outage start ahead of the api clock beyond the 5 min skew
// is refused; older than 7 days is stale (SA R5-3, round 6: the late-critical path sends it hourly).
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 19:30 UTC: already 00:30 of the next day in Tashkent (UTC+5).
const NOW = Date.parse('2030-03-01T19:30:00.000Z');

const alert = (name: OwnerAlertKind, refId: string): NotifyJob => ({
  kind: 'OWNER_ALERT',
  alert: name,
  refId,
});
function freshness(job: NotifyJob, nowMs = NOW) {
  const match = workerRefMatch(job);
  if (match === null) throw new Error(`no match: ${job.refId}`);
  return workerRefFreshness(match, nowMs);
}
const day = (offsetDays: number) => tashkentDayKey(new Date(NOW + offsetDays * DAY));

describe('reconcile* refs: the Tashkent day', () => {
  it.each<OwnerAlertKind>(['reconcileOk', 'reconcileMismatch', 'reconcileFailed'])(
    '%s: today in Tashkent ± 1 is current, older stale, later refused',
    (name) => {
      expect(day(0)).toBe('20300302');
      for (const d of [-1, 0, 1]) expect(freshness(alert(name, day(d)))).toBe('current');
      expect(freshness(alert(name, day(-2)))).toBe('stale');
      expect(freshness(alert(name, day(-400)))).toBe('stale');
      expect(freshness(alert(name, day(2)))).toBe('bad');
      expect(freshness(alert(name, '99991231'))).toBe('bad');
    },
  );

  it('is measured in Tashkent, not UTC: at 19:30 UTC the Tashkent tomorrow is 2 UTC days ahead', () => {
    // UTC says 2030-03-01; the Tashkent day after tomorrow-in-UTC is still only "tomorrow" there.
    expect(freshness(alert('reconcileOk', '20300303'))).toBe('current');
    expect(freshness(alert('reconcileOk', '20300228'))).toBe('stale');
  });

  it('a string of 8 digits that is no calendar date is refused by shape', () => {
    for (const ref of ['20301345', '20300230', '20300000', '00000000']) {
      expect(workerRefMatch(alert('reconcileOk', ref))).toBeNull();
    }
  });
});

describe('listenerDown: the outage start', () => {
  const ref = (sinceMs: number) =>
    alert('listenerDown', alertRef.listenerDown(new Date(NOW - sinceMs), new Date(NOW)));

  it('from just now to 7 days back is current', () => {
    for (const ago of [0, 5 * 60_000, 6 * DAY, WORKER_REF_INSTANT_MAX_AGE_MS]) {
      expect(freshness(ref(ago))).toBe('current');
    }
  });

  it('older than 7 days is stale; ahead of the api clock beyond the skew is refused', () => {
    expect(freshness(ref(WORKER_REF_INSTANT_MAX_AGE_MS + 1))).toBe('stale');
    expect(freshness(ref(400 * DAY))).toBe('stale');
    expect(freshness(ref(-4 * 60_000))).toBe('current');
    expect(freshness(ref(-6 * 60_000))).toBe('bad');
    expect(
      freshness(alert('listenerDown', `999999999999999_${String(Math.floor(NOW / HOUR))}`)),
    ).toBe('bad');
  });
});
