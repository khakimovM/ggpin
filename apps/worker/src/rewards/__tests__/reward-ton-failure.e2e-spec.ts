import { payRequest, rowsOf } from '../../ton/__tests__/ton-e2e.fixtures';
import { countsOf, useReconcileE2e } from '../../reconcile/orders/__tests__/reconcile-e2e.harness';

// Fulfillment review M-3 (phase 10 S3), CLAUDE.md invariant 4 on the real database: the delivery
// rewards are written in the DELIVERED transaction of a TON payout, so a reward that cannot be
// written rolls that transaction back AFTER the money left. The payout must then never be signed
// or sent again: the order goes to NEEDS_REVIEW (CONFIRM_TIMEOUT) with its transfer kept, and once
// the reward can be written the reconciler's sweeps deliver it with exactly one decision.
// The failure is a test trigger of this file that refuses THIS order's OrderReward insert (like the
// GG001 guard of order-reconcile-races.e2e-spec.ts). FULFILLMENT_DRY_RUN=true, in-memory chain.

const r = useReconcileE2e();
const { t } = r;

async function refuseRewardsOf(orderId: string): Promise<() => Promise<void>> {
  const guard = `ggpin_test_rw_${orderId.toLowerCase()}`;
  await t.db.$executeRawUnsafe(`
    CREATE FUNCTION ${guard}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW."orderId" = '${orderId}' THEN
        RAISE EXCEPTION 'test: the OrderReward of this order cannot be written' USING ERRCODE = 'GG001';
      END IF;
      RETURN NEW;
    END $$`);
  await t.db.$executeRawUnsafe(
    `CREATE TRIGGER ${guard} BEFORE INSERT ON "OrderReward" FOR EACH ROW EXECUTE FUNCTION ${guard}()`,
  );
  return async () => {
    await t.db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${guard} ON "OrderReward"`);
    await t.db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${guard}()`);
  };
}

describe('a reward that cannot be written never pays twice (invariant 4)', () => {
  it('no second sign or send, NEEDS_REVIEW with the transfer kept, then one decision', async () => {
    const rec = await r.boot();
    const fixture = await r.order();
    const allow = await refuseRewardsOf(fixture.orderId);
    const sentBefore = t.gateway.callCount('sendBoc');
    try {
      // The message lands; the DELIVERED commit fails on the reward every time it is tried.
      const result = await rec.sender.pay(payRequest(fixture));
      expect(result).toMatchObject({ status: 'REVIEW', transferStatus: 'BROADCAST' });
      const rows = await rowsOf(t.db, fixture);
      expect(rows.order).toMatchObject({ status: 'NEEDS_REVIEW', statusReason: 'CONFIRM_TIMEOUT' });
      expect(rows.transfer?.status).toBe('BROADCAST');
      // A tick while the reward still fails: the reconciler signs and sends nothing either.
      expect(countsOf(await rec.service.tick(), 'review')).toEqual({ guardRefused: 1 });
      expect((await rowsOf(t.db, fixture)).order.status).toBe('NEEDS_REVIEW');
    } finally {
      await allow();
    }
    expect(t.gateway.callCount('sendBoc') - sentBefore).toBe(1);
    expect(await t.db.tonTransfer.count({ where: { attemptId: fixture.attemptId } })).toBe(1);
    expect(await t.db.fulfillmentAttempt.count({ where: { orderId: fixture.orderId } })).toBe(1);
    expect(await t.db.orderReward.count({ where: { orderId: fixture.orderId } })).toBe(0);

    // The reward can be written again: the sweeps deliver the order, once, with one decision.
    expect(countsOf(await rec.service.tick(), 'review')).toEqual({ delivered: 1 });
    const after = await rowsOf(t.db, fixture);
    expect(after.order.status).toBe('DELIVERED');
    expect(after.transfer?.status).toBe('CONFIRMED');
    expect(await t.db.orderReward.count({ where: { orderId: fixture.orderId } })).toBe(1);
    expect(t.gateway.callCount('sendBoc') - sentBefore).toBe(1);
    expect(await t.db.tonTransfer.count({ where: { attemptId: fixture.attemptId } })).toBe(1);
    // A further tick finds nothing to do for the order.
    expect(countsOf(await rec.service.tick(), 'review')).toEqual({});
    expect(await t.db.orderReward.count({ where: { orderId: fixture.orderId } })).toBe(1);
  });
});
