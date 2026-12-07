import { SimulatedFragmentAdapter } from '../../adapters/simulator/simulated-fragment.adapter';
import { pinChain } from '../../ton/__tests__/ton-e2e.harness';
import { attemptsOf, orderRow } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';

// Owner 2026-12-02 (Q-3 variant B): the provider's "we paid" call (Fragment confirmReq) runs only
// AFTER the order is DELIVERED on chain, once, and whatever it does (fail, throw) the order stays
// DELIVERED and nothing is paid again.

const t = useFulfillE2e();

/** The simulator with an after-payment hook that records its calls (and may throw). */
class AfterPaidFragment extends SimulatedFragmentAdapter {
  readonly calls: { orderId: string; status: string | null }[] = [];
  fail = false;

  async afterPaid(orderId: string): Promise<void> {
    // The order is already DELIVERED when the hook runs.
    const row = await orderRow(t.db, orderId);
    this.calls.push({ orderId, status: row.status });
    if (this.fail) throw new Error('confirmReq refused');
  }
}

async function bootWithHook(fail: boolean) {
  const adapter = new AfterPaidFragment(t.env, t.script);
  adapter.fail = fail;
  const worker = await t.boot({ adapters: new Map([['FRAGMENT', adapter]]) });
  return { adapter, worker };
}

describe('fulfill-order: the after-payment call (Q-3 B)', () => {
  it('runs once after DELIVERED', async () => {
    pinChain(t.gateway, 0);
    const { adapter, worker } = await bootWithHook(false);
    const order = await t.order();
    await expect(worker.service.run(order.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    expect((await orderRow(t.db, order.orderId)).status).toBe('DELIVERED');
    expect(adapter.calls).toEqual([{ orderId: order.orderId, status: 'DELIVERED' }]);
    expect(t.gateway.callCount('sendBoc')).toBe(1);
  });

  it('a throwing hook changes nothing: DELIVERED, one payment, no retry', async () => {
    pinChain(t.gateway, 0);
    const { adapter, worker } = await bootWithHook(true);
    const order = await t.order();
    await expect(worker.service.run(order.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    expect((await orderRow(t.db, order.orderId)).status).toBe('DELIVERED');
    expect(adapter.calls).toHaveLength(1);
    expect(await attemptsOf(t.db, order.orderId)).toHaveLength(1);
    expect(t.gateway.callCount('sendBoc')).toBe(1);
  });

  it('a held order never calls it', async () => {
    const { adapter, worker } = await bootWithHook(false);
    t.script.setDefault('PRICE_UP');
    const order = await t.order();
    await worker.service.run(order.orderId, { finalAttempt: false });
    expect((await orderRow(t.db, order.orderId)).status).toBe('HELD');
    expect(adapter.calls).toEqual([]);
  });
});
