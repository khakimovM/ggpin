import { randomBytes } from 'node:crypto';
import { failSupplierOrderAndRefund } from '@repo/db';
import { namespacedProviderRef } from '../../adapters/provider-ref';
import { FRAGMENT_UP } from '../../adapters/simulator/__tests__/fragment-health-up';
import { SIM_GAMES_ADAPTER } from '../../adapters/simulator/simulated-games-prices';
import { hasSupplierOrders, type SupplierOrderAdapter } from '../../adapters/supplier-orders';
import { buildE2eEnv } from '../../config/__tests__/e2e-env';
import { buildAdapterRegistry } from '../adapter-registry';
import { SupplierOrdersRepository } from '../supplier-orders.repository';
import { assertSupplierRefundCap } from '../supplier-refund-cap';
import { attemptsOf, ledgerOf, orderRow } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';
import { GAME_COST_MICRO_USDT, paidGameOrder, playerId } from './supplier-order.fixtures';

// D-108 (audit M-1) on the real database: how much one supplier's own "failed" may refund without a
// human in 24 hours. The sum is per adapter code, so each test has a supplier of its own: nothing that
// other suites or earlier runs left in the shared database counts.

const t = useFulfillE2e();

let code = '';
beforeEach(() => {
  code = `SIMCAP_${randomBytes(5).toString('hex').toUpperCase()}`;
});

/** The simulated game supplier under this test's own code. */
function ownSupplier(): SupplierOrderAdapter {
  const sim = buildAdapterRegistry(t.env, t.script, FRAGMENT_UP).get(SIM_GAMES_ADAPTER);
  if (sim === undefined || !hasSupplierOrders(sim)) throw new Error('no simulated game supplier');
  return {
    code,
    costCurrency: sim.costCurrency,
    supplierOrders: sim.supplierOrders,
    validateRecipient: (...args) => sim.validateRecipient(...args),
    quote: (...args) => sim.quote(...args),
    prepare: async (...args) => {
      const result = await sim.prepare(...args);
      if (result.status !== 'READY') return result;
      return { status: 'READY', prepared: { ...result.prepared, adapter: code } };
    },
    send: (...args) => sim.send(...args),
    confirm: (...args) => sim.confirm(...args),
    getBalance: () => sim.getBalance(),
    health: () => sim.health(),
  };
}

const bootWithCap = (max: bigint) =>
  t.boot({
    adapters: new Map([[code, ownSupplier()]]),
    env: { ...buildE2eEnv(), SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT: max },
  });

async function failingOrder(userId?: string) {
  const player = playerId();
  const ref = namespacedProviderRef(code, `sim_${player}`);
  const options = { adapter: code, ...(userId === undefined ? {} : { userId }) };
  const fixture = await paidGameOrder(t.db, player, ref, options);
  t.track(fixture.orderId);
  t.script.set(fixture.orderId, 'SUPPLIER_FAILED');
  return fixture;
}
const kindsOf = async (orderId: string) => (await ledgerOf(t.db, orderId)).map((e) => e.kind);
const alertOf = (alert: 'supplierRefundLimit' | 'supplierOrderRefunded', refId: string) =>
  t.hasJob({ kind: 'OWNER_ALERT', alert, refId });

it('over the cap: NEEDS_REVIEW, no money moves, the attempt stays open, the owner is told', async () => {
  const worker = await bootWithCap(GAME_COST_MICRO_USDT);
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

it('one customer has a share of the cap (Y-5): a fifth', async () => {
  // A fifth of it is exactly two orders.
  const worker = await bootWithCap(10n * GAME_COST_MICRO_USDT);
  const settle = async (userId?: string) => {
    const fixture = await failingOrder(userId);
    await worker.service.run(fixture.orderId, { finalAttempt: false });
    const { status } = await orderRow(t.db, fixture.orderId);
    return { ...fixture, status };
  };
  const first = await settle();
  const second = await settle(first.userId);
  const third = await settle(first.userId);
  expect([first, second, third].map(({ status }) => status)).toEqual([
    'REFUNDED',
    'REFUNDED',
    'NEEDS_REVIEW',
  ]);
  expect(await kindsOf(third.orderId)).toEqual(['PURCHASE']);
  // Not the supplier's cap: the owner is not told that its refunds stopped, and others go on.
  expect(await alertOf('supplierRefundLimit', third.orderId)).toBe(false);
  expect((await settle()).status).toBe('REFUNDED');
});

it('the first refund of a customer is not held to the share, the second is (L-8)', async () => {
  // A share of 0.4 of one order.
  const worker = await bootWithCap(2n * GAME_COST_MICRO_USDT);
  const first = await failingOrder();
  const second = await failingOrder(first.userId);
  for (const { orderId } of [first, second]) {
    await worker.service.run(orderId, { finalAttempt: false });
  }
  expect((await orderRow(t.db, first.orderId)).status).toBe('REFUNDED');
  expect((await orderRow(t.db, second.orderId)).status).toBe('NEEDS_REVIEW');
  expect(await alertOf('supplierRefundLimit', second.orderId)).toBe(false);
});

it('two refunds at once, room for one: the second waits for the first and is over the cap', async () => {
  const [first, second] = [await failingOrder(), await failingOrder()];
  const max = GAME_COST_MICRO_USDT;
  const [workerA, workerB] = [await bootWithCap(max), await bootWithCap(max)];

  // The first refund has passed the cap and is not committed yet when the second one is settled.
  let letCommit: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (letCommit = resolve));
  const passed = new Promise<void>((resolve) => {
    const orders = workerA.moduleRef.get(SupplierOrdersRepository);
    jest.spyOn(orders, 'refund').mockImplementation((orderId, proof, response) =>
      t.db.$transaction(
        async (tx) => {
          const outcome = await failSupplierOrderAndRefund(tx, { orderId, proof, response });
          await assertSupplierRefundCap(tx, { adapter: proof.adapter, orderId }, max);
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
