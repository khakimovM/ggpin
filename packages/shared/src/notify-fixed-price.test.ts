import { describe, expect, it } from 'vitest';
import {
  API_ONLY_NOTIFY_ALERTS,
  BANKFEED_NOTIFY_ALERTS,
  CRITICAL_OWNER_ALERTS,
  EPISODE_PERIOD_MS,
  FULFILLMENT_ALERT_KINDS,
  FULFILLMENT_ALERT_PARAMS,
  FULFILLMENT_NOTIFY_ALERTS,
  REDIS_KEY_OWNERS,
  fixedPriceAlertRef,
  notifyJobId,
  notifyJobSchema,
  workerMayNotify,
  workerRefFreshness,
  workerRefMatch,
  type NotifyJob,
} from './index';

// D-87 (5): the fixed-price alerts of the worker's fixed-price watch. Synthetic cuid2-shaped ids.
const SKU = 'skua1b2c3d4e5f6g7h8i9j0k';
const NOW = Date.parse('2030-03-01T10:20:00.000Z');
const DAY = EPISODE_PERIOD_MS.abandoned;
const KINDS = ['fixedPriceBelowFloor', 'fixedPriceRestored'] as const;

const job = (alert: (typeof KINDS)[number], refId: string): NotifyJob => ({
  kind: 'OWNER_ALERT',
  alert,
  refId,
});

describe('fixed-price alerts (D-87 (5))', () => {
  it('are fulfillment alerts, queued by the fulfillment role only, never critical', () => {
    for (const alert of KINDS) {
      expect(FULFILLMENT_ALERT_KINDS).toContain(alert);
      expect(FULFILLMENT_NOTIFY_ALERTS as readonly string[]).toContain(alert);
      expect(BANKFEED_NOTIFY_ALERTS as readonly string[]).not.toContain(alert);
      expect(API_ONLY_NOTIFY_ALERTS as readonly string[]).not.toContain(alert);
      expect(CRITICAL_OWNER_ALERTS).not.toContain(alert);
      const ref = fixedPriceAlertRef(SKU, NOW);
      expect(workerMayNotify('fulfillment', job(alert, ref))).toBe(true);
      expect(workerMayNotify('bankfeed', job(alert, ref))).toBe(false);
    }
  });

  it('declare the placeholders the renderer fills', () => {
    expect(FULFILLMENT_ALERT_PARAMS.fixedPriceBelowFloor).toEqual([
      'product',
      'sku',
      'price',
      'floor',
    ]);
    expect(FULFILLMENT_ALERT_PARAMS.fixedPriceRestored).toEqual(['product', 'sku']);
  });

  it('the ref is `<skuId>_<UTC day>`: one job id per pack, kind and day', () => {
    const ref = fixedPriceAlertRef(SKU, NOW);
    expect(ref).toBe(`${SKU}_${String(Math.floor(NOW / DAY))}`);
    const sameDay = fixedPriceAlertRef(SKU, NOW + 13 * 60 * 60_000 - 1);
    const nextDay = fixedPriceAlertRef(SKU, NOW + 14 * 60 * 60_000);
    const id = notifyJobId(job('fixedPriceBelowFloor', ref));
    expect(notifyJobId(job('fixedPriceBelowFloor', sameDay))).toBe(id);
    expect(notifyJobId(job('fixedPriceBelowFloor', nextDay))).not.toBe(id);
    expect(notifyJobId(job('fixedPriceRestored', ref))).not.toBe(id);
    for (const alert of KINDS)
      expect(notifyJobSchema.safeParse(job(alert, ref)).success).toBe(true);
  });

  it('the api reads the pack back from the ref and checks the day (± 1)', () => {
    for (const alert of KINDS) {
      const match = workerRefMatch(job(alert, fixedPriceAlertRef(SKU, NOW)));
      expect(match?.subject).toEqual({ table: 'sku', id: SKU });
      if (match === null) throw new Error('no match');
      expect(workerRefFreshness(match, NOW)).toBe('current');
      expect(workerRefFreshness(match, NOW + DAY)).toBe('current');
      expect(workerRefFreshness(match, NOW + 2 * DAY)).toBe('stale');
      expect(workerRefFreshness(match, NOW - 2 * DAY)).toBe('bad');
    }
  });

  it.each([SKU, `${SKU}_x`, `${SKU}_lock_1`, 'Robert_20000', `${SKU.toUpperCase()}_20000`])(
    'refuses the ref %s',
    (refId) => {
      for (const alert of KINDS) expect(workerRefMatch(job(alert, refId))).toBeNull();
    },
  );

  it('the below mark is a fulfillment-only Redis key (the ACL template carries it)', () => {
    const owner = REDIS_KEY_OWNERS.find((o) => o.pattern === 'fixed-price:below:*');
    expect(owner?.access).toEqual({ fulfillment: 'rw' });
  });
});
