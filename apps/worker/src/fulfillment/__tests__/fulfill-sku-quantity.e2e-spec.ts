import type { PremiumMonths } from '@repo/shared';
import { pinChain } from '../../ton/__tests__/ton-e2e.harness';
import { release } from './attempt-release.fixtures';
import { attemptsOf, orderRow, transfersOf } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';
import {
  PREMIUM_NANO,
  RecordingFragment,
  premiumOrder,
  requestedNano,
} from './premium-e2e.fixtures';

// 9-B S-6 regression (plan p9-9b §6 9B-M2): an admin may change a package's `quantity` after an
// order for it was paid (`PATCH /admin/skus/:id`, docs/04 «Katalog»). The order keeps what
// the customer bought: fulfillment hands the adapter `Order.quantity`, never the SKU's current one,
// and pays the price of THAT quantity (FULFILLMENT_DRY_RUN simulators, the in-memory chain).
// The admin write is the same UPDATE of `Sku.quantity` the catalog service makes; the API cannot
// run the worker, so the write is made here and restored after.

const t = useFulfillE2e();

describe('fulfill-order delivers the quantity of the order, not the edited package (S-6)', () => {
  it('a paid 3-month Premium order whose SKU became 12 months: prepare gets 3, the payout is the 3-month price', async () => {
    pinChain(t.gateway, 0);
    const fragment = new RecordingFragment(t.env, t.script);
    const worker = await t.boot({ adapters: new Map([['FRAGMENT', fragment]]) });
    const fixture = await premiumOrder(t.db, 3);
    t.track(fixture.orderId);

    await t.db.sku.update({ where: { id: fixture.skuId }, data: { quantity: 12 } });
    try {
      await expect(worker.service.run(fixture.orderId, { finalAttempt: false })).resolves.toBe(
        'DONE',
      );
    } finally {
      await t.db.sku.update({ where: { id: fixture.skuId }, data: { quantity: 3 } });
    }

    expect(await orderRow(t.db, fixture.orderId)).toEqual(
      expect.objectContaining({ status: 'DELIVERED' }),
    );
    const stored = await t.db.order.findUniqueOrThrow({
      where: { id: fixture.orderId },
      select: { quantity: true, skuId: true },
    });
    expect(stored).toEqual({ quantity: 3, skuId: fixture.skuId });
    expect(fragment.seen).toHaveLength(1);
    expect(fragment.seen[0]).toEqual(
      expect.objectContaining({ sku: { id: fixture.skuId, quantity: 3 } }),
    );
    const attempts = await attemptsOf(t.db, fixture.orderId);
    expect(attempts.map((a) => [a.status, a.costMinor])).toEqual([['CONFIRMED', PREMIUM_NANO[3]]]);
    expect(requestedNano(attempts[0]?.request)).toBe(PREMIUM_NANO[3]);
    const transfers = await transfersOf(t.db, fixture.orderId);
    expect(transfers.map((x) => [x.status, x.amountNanoTon])).toEqual([
      ['CONFIRMED', PREMIUM_NANO[3]],
    ]);
  });

  // 9B-M SA residual: the other direction (a 12-month order whose SKU became 3 months).
  it('a paid 12-month order whose SKU became 3 months: prepare gets 12, the payout is the 12-month price', async () => {
    pinChain(t.gateway, 0);
    const fragment = new RecordingFragment(t.env, t.script);
    const worker = await t.boot({ adapters: new Map([['FRAGMENT', fragment]]) });
    const fixture = await premiumOrder(t.db, 12);
    t.track(fixture.orderId);

    await withSkuQuantity(fixture.skuId, 3, 12, async () => {
      await expect(worker.service.run(fixture.orderId, { finalAttempt: false })).resolves.toBe(
        'DONE',
      );
    });

    await expectDeliveredAs(fixture, 12, fragment);
  });

  // HELD (the price rose past the ceiling), the SKU edited while it waits, then the OWNER releases
  // it: the resumed run still reads Order.quantity, so the customer gets the term they paid for.
  it('a HELD 6-month order whose SKU became 12 months, then released: delivered as 6 months', async () => {
    pinChain(t.gateway, 0);
    const fragment = new RecordingFragment(t.env, t.script);
    const worker = await t.boot({ adapters: new Map([['FRAGMENT', fragment]]) });
    const fixture = await premiumOrder(t.db, 6);
    t.track(fixture.orderId);
    t.script.set(fixture.orderId, 'PRICE_UP');
    await expect(worker.service.run(fixture.orderId, { finalAttempt: false })).resolves.toBe(
      'DONE',
    );
    expect(await orderRow(t.db, fixture.orderId)).toEqual(
      expect.objectContaining({ status: 'HELD', statusReason: 'PRICE_ABOVE_MAX' }),
    );
    expect(await attemptsOf(t.db, fixture.orderId)).toHaveLength(0);

    await withSkuQuantity(fixture.skuId, 12, 6, async () => {
      t.script.set(fixture.orderId, 'OK');
      expect(await release(t.db, fixture.orderId, { kind: 'CLI' })).toBe(true);
      await expect(worker.service.run(fixture.orderId, { finalAttempt: false })).resolves.toBe(
        'DONE',
      );
    });

    // Both prepares (the held one and the resumed one) were asked for 6 months.
    expect(fragment.seen.map((c) => c.sku.quantity)).toEqual([6, 6]);
    await expectDeliveredAs(fixture, 6, fragment);
  });
});

/** Runs `body` while the SKU's quantity is `edited`, as the admin's catalog write leaves it. */
async function withSkuQuantity(
  skuId: string,
  edited: number,
  original: number,
  body: () => Promise<void>,
): Promise<void> {
  await t.db.sku.update({ where: { id: skuId }, data: { quantity: edited } });
  try {
    await body();
  } finally {
    await t.db.sku.update({ where: { id: skuId }, data: { quantity: original } });
  }
}

async function expectDeliveredAs(
  fixture: { readonly orderId: string; readonly skuId: string },
  months: PremiumMonths,
  fragment: RecordingFragment,
): Promise<void> {
  expect(await orderRow(t.db, fixture.orderId)).toEqual(
    expect.objectContaining({ status: 'DELIVERED' }),
  );
  const stored = await t.db.order.findUniqueOrThrow({
    where: { id: fixture.orderId },
    select: { quantity: true },
  });
  expect(stored.quantity).toBe(months);
  expect(fragment.seen.at(-1)).toEqual(
    expect.objectContaining({ sku: { id: fixture.skuId, quantity: months } }),
  );
  const attempts = await attemptsOf(t.db, fixture.orderId);
  expect(attempts.map((a) => [a.status, a.costMinor])).toEqual([
    ['CONFIRMED', PREMIUM_NANO[months]],
  ]);
  expect(requestedNano(attempts[0]?.request)).toBe(PREMIUM_NANO[months]);
  const transfers = await transfersOf(t.db, fixture.orderId);
  expect(transfers.map((x) => [x.status, x.amountNanoTon])).toEqual([
    ['CONFIRMED', PREMIUM_NANO[months]],
  ]);
}
