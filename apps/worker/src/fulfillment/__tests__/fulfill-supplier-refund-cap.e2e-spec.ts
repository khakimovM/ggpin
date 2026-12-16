import { failSupplierOrderAndRefund } from '@repo/db';
import { buildE2eEnv } from '../../config/__tests__/e2e-env';
import { SupplierOrdersRepository } from '../supplier-orders.repository';
import { assertSupplierRefundCap } from '../supplier-refund-cap';
import { attemptsOf, ledgerOf, orderRow } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';
import { GAME_COST_MICRO_USDT, paidGameOrder } from './supplier-order.fixtures';

// D-108 (audit M-1) on the real database: how much one supplier's own "failed" may refund without a
// human in 24 hours. Every SIM_GAMES refund of the shared test database counts, so each cap is set
// relative to what is there.

const t = useFulfillE2e();

/** Today's sum: the smallest cap the check accepts. */
async function refunded(): Promise<bigint> {
  const fits = (max: bigint) =>
    t.db
      .$transaction((tx) => assertSupplierRefundCap(tx, 'SIM_GAMES', max))
      .then(() => true)
      .catch(() => false);
  let [low, high] = [-1n, 1_000_000_000_000n];
  while (high - low > 1n) {
    const middle = (low + high) / 2n;
    if (await fits(middle)) high = middle;
    else low = middle;
  }
  return high;
}

const bootWithRoomFor = async (orders: bigint) =>
  t.boot({
    env: {
      ...buildE2eEnv(),
      SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT: (await refunded()) + orders * GAME_COST_MICRO_USDT,
    },
  });

async function failingOrder() {
  const fixture = await paidGameOrder(t.db);
  t.track(fixture.orderId);
  t.script.set(fixture.orderId, 'SUPPLIER_FAILED');
  return fixture;
}
const kindsOf = async (orderId: string) => (await ledgerOf(t.db, orderId)).map((e) => e.kind);
const alertOf = (alert: 'supplierRefundLimit' | 'supplierOrderRefunded', refId: string) =>
  t.hasJob({ kind: 'OWNER_ALERT', alert, refId });

it('over the cap: NEEDS_REVIEW, no money moves, the attempt stays open, the owner is told', async () => {
  const worker = await bootWithRoomFor(1n);
  const [first, second] = [await failingOrder(), await failingOrder()];
  for (const fixture of [first, second]) {
    await expect(worker.service.run(fixture.orderId, { finalAttempt: false })).resolves.toBe(
      'DONE',
    );
  }
  expect((await orderRow(t.db, first.orderId)).status).toBe('REFUNDED');
  expect(await alertOf('supplierOrderRefunded', first.orderId)).toBe(true);

  expect((await orderRow(t.db, second.orderId)).status).toBe('NEEDS_REVIEW');
  expect(await kindsOf(second.orderId)).toEqual(['PURCHASE']);
  const [attempt] = await attemptsOf(t.db, second.orderId);
  expect(attempt).toMatchObject({ status: 'UNKNOWN', error: null });
  expect(attempt?.response).not.toHaveProperty('supplierStatus');
  expect(await alertOf('supplierRefundLimit', second.orderId)).toBe(true);
  expect(await alertOf('supplierOrderRefunded', second.orderId)).toBe(false);
});

it('two refunds at once, room for one: the second waits for the first and is over the cap', async () => {
  const [first, second] = [await failingOrder(), await failingOrder()];
  const max = (await refunded()) + GAME_COST_MICRO_USDT;
  const env = { ...buildE2eEnv(), SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT: max };
  const [workerA, workerB] = [await t.boot({ env }), await t.boot({ env })];

  // The first refund has passed the cap and is not committed yet when the second one is settled.
  let letCommit: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (letCommit = resolve));
  const passed = new Promise<void>((resolve) => {
    const orders = workerA.moduleRef.get(SupplierOrdersRepository);
    jest.spyOn(orders, 'refund').mockImplementation((orderId, proof, response) =>
      t.db.$transaction(
        async (tx) => {
          const outcome = await failSupplierOrderAndRefund(tx, { orderId, proof, response });
          await assertSupplierRefundCap(tx, proof.adapter, max);
          resolve();
          await held;
          return outcome;
        },
        { timeout: 20_000 },
      ),
    );
  });
  const runA = workerA.service.run(first.orderId, { finalAttempt: false });
  await passed;
  const runB = workerB.service.run(second.orderId, { finalAttempt: false });
  // Without the supplier's lock the second one sums without the first, and is done by now.
  await Promise.race([runB, new Promise((resolve) => setTimeout(resolve, 2_000))]);
  letCommit();
  await Promise.all([runA, runB]);

  expect((await orderRow(t.db, first.orderId)).status).toBe('REFUNDED');
  expect((await orderRow(t.db, second.orderId)).status).toBe('NEEDS_REVIEW');
  expect(await kindsOf(second.orderId)).toEqual(['PURCHASE']);
});
