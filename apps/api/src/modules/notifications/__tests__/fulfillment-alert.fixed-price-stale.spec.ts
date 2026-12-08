import { FulfillmentAlertRenderer, type SkuPriceBook } from '../fulfillment-alert.renderer';
import { NO_PRICE_BOOK, fakeSources } from './order-notify.test-fixtures';
import { FLOOR_BOOK, SKU_ROW } from './fulfillment-alert.sku-fixtures';

// D-87 review SA L-1: a fixed-price alert that is no longer true when the api renders it is
// dropped (`silenced`, the consumer completes it as skipped-stale). The fixture prices the pack's
// floor at 4 526 316 tiyin (45 264 so'm shown); its stored fixed price is 40 000 so'm (below).
// Synthetic rows only.
const NOW = new Date('2030-01-01T09:00:00.000Z');
const REF = 'cmsku1_21915';
type Row = typeof SKU_ROW | null;

function renderer(row: Row, prices: SkuPriceBook = FLOOR_BOOK): FulfillmentAlertRenderer {
  return new FulfillmentAlertRenderer(
    fakeSources({ sku: () => Promise.resolve(row) }),
    { now: () => NOW },
    prices,
  );
}

const covered = { ...SKU_ROW, fixedPriceTiyin: 5_000_000n };

describe('fixed-price alerts: stale ones are dropped (SA L-1)', () => {
  it('below: sent while the pack is below, dropped once it covers its floor', async () => {
    expect(await renderer(SKU_ROW).silenced('fixedPriceBelowFloor', REF)).toBe(false);
    expect(await renderer(covered).silenced('fixedPriceBelowFloor', REF)).toBe(true);
  });

  it('restored: sent while the pack covers its floor, dropped once it is below again', async () => {
    expect(await renderer(covered).silenced('fixedPriceRestored', REF)).toBe(false);
    expect(await renderer(SKU_ROW).silenced('fixedPriceRestored', REF)).toBe(true);
  });

  it('the whole so‘m the floor is shown as covers it; one so‘m less is below', async () => {
    const shown = { ...SKU_ROW, fixedPriceTiyin: 4_526_400n };
    expect(await renderer(shown).silenced('fixedPriceBelowFloor', REF)).toBe(true);
    expect(await renderer(shown).silenced('fixedPriceRestored', REF)).toBe(false);
    const less = { ...SKU_ROW, fixedPriceTiyin: 4_526_300n };
    expect(await renderer(less).silenced('fixedPriceBelowFloor', REF)).toBe(false);
    expect(await renderer(less).silenced('fixedPriceRestored', REF)).toBe(true);
  });

  it.each(['fixedPriceBelowFloor', 'fixedPriceRestored'] as const)(
    '%s: dropped when the fixed price was removed or the pack is gone',
    async (kind) => {
      const removed = { ...SKU_ROW, fixedPriceTiyin: null };
      expect(await renderer(removed).silenced(kind, REF)).toBe(true);
      expect(await renderer(null).silenced(kind, REF)).toBe(true);
    },
  );

  it('no fresh inputs now: below is sent (safe side), restored is dropped', async () => {
    expect(await renderer(SKU_ROW, NO_PRICE_BOOK).silenced('fixedPriceBelowFloor', REF)).toBe(
      false,
    );
    expect(await renderer(covered, NO_PRICE_BOOK).silenced('fixedPriceRestored', REF)).toBe(true);
  });

  it('a database error is thrown, not read as an answer (the consumer then does not drop it)', async () => {
    const down: SkuPriceBook = { evaluateUnchecked: () => Promise.reject(new Error('db down')) };
    await expect(renderer(SKU_ROW, down).silenced('fixedPriceBelowFloor', REF)).rejects.toThrow(
      'db down',
    );
  });

  it('other alerts are not judged here', async () => {
    const r = renderer(null);
    expect(await r.silenced('fragmentAdapterDown', 'SHAPE_21915')).toBe(false);
    expect(await r.silenced('held', 'cmorder1_cmattempt1')).toBe(false);
  });
});
