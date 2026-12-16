import { setTimeout as sleep } from 'node:timers/promises';
import { simulatedGamesRef } from '../../adapters/simulator/simulated-games.adapter';
import { pinChain } from '../../ton/__tests__/ton-e2e.harness';
import { SupplierOrdersRepository } from '../supplier-orders.repository';
import {
  attemptsOf,
  ledgerOf,
  orderRow,
  timelineOf,
  type OrderFixture,
} from './fulfill-e2e.fixtures';
import { GrantingLockStore, useFulfillE2e, type FulfillInstance } from './fulfill-e2e.harness';
import { GAME_PRICE_TIYIN, paidGameOrder, playerId } from './supplier-order.fixtures';

// D-108 on the real database, with the simulated supplier that has no idempotency key: every POST it
// gets is one more paid order in ITS list (`script.gameOrders`, which outlives a worker). Whatever
// crashes, races or is lost, that list never has two orders of ours for one order of a customer.

const t = useFulfillE2e();

const run = (instance: FulfillInstance, orderId: string) =>
  instance.service.run(orderId, { finalAttempt: false });

async function gameOrder(player: string = playerId()) {
  const fixture = await paidGameOrder(t.db, player);
  t.track(fixture.orderId);
  return fixture;
}

/** The orders the supplier took for this order of ours: what we really paid for. */
const paidAtSupplier = (orderId: string) =>
  t.script.gameOrders.all().filter((order) => order.ourRef === simulatedGamesRef(orderId));

async function state(fixture: OrderFixture) {
  const [order, attempts, ledger] = await Promise.all([
    orderRow(t.db, fixture.orderId),
    attemptsOf(t.db, fixture.orderId),
    ledgerOf(t.db, fixture.orderId),
  ]);
  return { order, attempts, ledger, paid: paidAtSupplier(fixture.orderId) };
}

const REFUNDED_ONCE = [
  { kind: 'PURCHASE', amountTiyin: -GAME_PRICE_TIYIN },
  { kind: 'REFUND', amountTiyin: GAME_PRICE_TIYIN },
];

beforeEach(() => {
  t.script.gameOrders.slowTopupMs = 60_000;
  t.script.gameOrders.lateIdMs = 0;
});

describe('one POST in the life of an order', () => {
  it('paid, named, delivered: the supplier id is on the attempt; a second run does nothing', async () => {
    const fixture = await gameOrder();
    await expect(run(t.main, fixture.orderId)).resolves.toBe('DONE');
    const { order, attempts, paid } = await state(fixture);
    expect(order.status).toBe('DELIVERED');
    expect(paid).toHaveLength(1);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ status: 'CONFIRMED', supplierOrderId: paid[0]?.id });
    await expect(run(t.main, fixture.orderId)).resolves.toBe('REPLAYED');
    expect(paidAtSupplier(fixture.orderId)).toHaveLength(1);
    expect(t.executedOnChain()).toBe(0);
  });

  it('the worker dies between the SENDING commit and the POST: never sent afterwards, a person looks', async () => {
    const fixture = await gameOrder();
    t.main.hooks.afterSendingFn = () => Promise.reject(new Error('killed'));
    await expect(run(t.main, fixture.orderId)).rejects.toThrow('killed');
    await t.kill(t.main);

    const second = await t.boot();
    await expect(run(second, fixture.orderId)).resolves.toBe('DONE');
    const { order, attempts, ledger, paid } = await state(fixture);
    expect([order.status, order.statusReason]).toEqual(['NEEDS_REVIEW', 'ADAPTER_ERROR']);
    expect(attempts.map((a) => [a.status, a.supplierOrderId])).toEqual([['UNKNOWN', null]]);
    expect(ledger).toHaveLength(1); // "not in the list" is never a refund
    expect(paid).toHaveLength(0);
  });

  it('the worker dies after the POST, before the id is stored: found in the list, delivered', async () => {
    const fixture = await gameOrder();
    const repository = t.main.moduleRef.get(SupplierOrdersRepository);
    jest.spyOn(repository, 'bind').mockRejectedValueOnce(new Error('killed'));
    await expect(run(t.main, fixture.orderId)).rejects.toThrow('killed');
    expect((await state(fixture)).attempts[0]).toMatchObject({
      status: 'SENDING',
      supplierOrderId: null,
    });
    await t.kill(t.main);

    const second = await t.boot();
    await expect(run(second, fixture.orderId)).resolves.toBe('DONE');
    const { order, attempts, paid } = await state(fixture);
    expect(order.status).toBe('DELIVERED');
    expect(paid).toHaveLength(1);
    expect(attempts.map((a) => a.supplierOrderId)).toEqual([paid[0]?.id]);
  });

  it('two runs at once, the order lock out of the way: one POST', async () => {
    const a = await t.boot({ lockStore: new GrantingLockStore() });
    const b = await t.boot({ lockStore: new GrantingLockStore() });
    const fixture = await gameOrder();
    await Promise.allSettled([run(a, fixture.orderId), run(b, fixture.orderId)]);
    expect(paidAtSupplier(fixture.orderId)).toHaveLength(1);
    expect((await state(fixture)).attempts).toHaveLength(1);
  });
});

describe('the answer to the POST is lost', () => {
  it('two customers of ours wait for the same player and pack: nobody guesses', async () => {
    const player = playerId();
    const [first, other] = [await gameOrder(player), await gameOrder(player)];
    for (const fixture of [first, other]) t.script.set(fixture.orderId, 'LATE_ID');
    t.script.gameOrders.lateIdMs = 60_000; // not in the list yet
    const waiting = await t.boot({ fulfillTiming: { supplierLookupSettleMs: 60_000 } });
    for (const fixture of [first, other]) {
      await expect(run(waiting, fixture.orderId)).resolves.toHaveProperty('waitMs');
    }
    // The list shows one of the two now. It matches both attempts, so it names neither.
    const spy = jest.spyOn(t.script.gameOrders, 'listed');
    spy.mockImplementation(() => paidAtSupplier(other.orderId));
    try {
      await expect(run(waiting, first.orderId)).resolves.toBe('DONE');
    } finally {
      spy.mockRestore();
    }
    const { order, attempts, paid } = await state(first);
    expect(order.status).toBe('NEEDS_REVIEW');
    expect(attempts[0]?.supplierOrderId).toBeNull();
    expect(paid).toHaveLength(1);
  });

  it('the id of another attempt is never taken over (UNIQUE adapter + supplierOrderId)', async () => {
    const [first, second] = [await gameOrder(), await gameOrder()];
    for (const fixture of [first, second]) t.script.set(fixture.orderId, 'SLOW');
    await run(t.main, first.orderId);
    const [owner] = await attemptsOf(t.db, first.orderId);
    t.main.hooks.afterSendingFn = () => Promise.reject(new Error('killed'));
    await expect(run(t.main, second.orderId)).rejects.toThrow('killed');
    const [other] = await attemptsOf(t.db, second.orderId);
    const repository = t.main.moduleRef.get(SupplierOrdersRepository);
    const id = owner?.supplierOrderId ?? '';
    await expect(repository.bind(second.orderId, other?.id ?? '', id, {})).resolves.toBe('TAKEN');
    // Nor is an id ever replaced by another one.
    await expect(repository.bind(first.orderId, owner?.id ?? '', 'other-1', {})).resolves.toBe(
      'TAKEN',
    );
    await expect(repository.bind(first.orderId, owner?.id ?? '', id, {})).resolves.toBe('BOUND');
    expect((await attemptsOf(t.db, second.orderId))[0]?.supplierOrderId).toBeNull();
  });
});

describe('a slow supplier', () => {
  it('gives the queue back, Stars is delivered meanwhile, a restarted worker goes on watching', async () => {
    const slow = await gameOrder();
    t.script.set(slow.orderId, 'SLOW');
    t.script.gameOrders.slowTopupMs = 2_000;
    await expect(run(t.main, slow.orderId)).resolves.toHaveProperty('waitMs');
    expect((await state(slow)).order.status).toBe('PROCESSING');

    pinChain(t.gateway, 0);
    const stars = await t.order();
    await expect(run(t.main, stars.orderId)).resolves.toBe('DONE');
    expect((await orderRow(t.db, stars.orderId)).status).toBe('DELIVERED');

    await t.kill(t.main);
    const second = await t.boot();
    await sleep(2_000);
    await expect(run(second, slow.orderId)).resolves.toBe('DONE');
    const { order, paid } = await state(slow);
    expect(order.status).toBe('DELIVERED');
    expect(paid).toHaveLength(1);
  });

  it('too long: NEEDS_REVIEW (CONFIRM_TIMEOUT) with its id, no refund, no second POST', async () => {
    const fixture = await gameOrder();
    t.script.set(fixture.orderId, 'TIMEOUT');
    const impatient = await t.boot({ fulfillTiming: { supplierConfirmTimeoutMs: 1 } });
    await expect(run(impatient, fixture.orderId)).resolves.toBe('DONE');
    const { order, attempts, ledger, paid } = await state(fixture);
    expect([order.status, order.statusReason]).toEqual(['NEEDS_REVIEW', 'CONFIRM_TIMEOUT']);
    expect(attempts[0]).toMatchObject({ status: 'UNKNOWN', supplierOrderId: paid[0]?.id });
    expect(ledger).toHaveLength(1);
    await expect(run(impatient, fixture.orderId)).resolves.toBe('REPLAYED');
    expect(paidAtSupplier(fixture.orderId)).toHaveLength(1);
  });
});

describe('the supplier reports a final failure', () => {
  it('refunded once, the customer is told; a replay refunds nothing more', async () => {
    const fixture = await gameOrder();
    t.script.set(fixture.orderId, 'SUPPLIER_FAILED');
    await expect(run(t.main, fixture.orderId)).resolves.toBe('DONE');
    const { order, attempts, ledger } = await state(fixture);
    expect([order.status, order.statusReason]).toEqual(['REFUNDED', 'ADAPTER_ERROR']);
    expect(attempts[0]).toMatchObject({ status: 'FAILED', error: 'SUPPLIER_NOT_DELIVERED' });
    expect(ledger).toEqual(expect.arrayContaining(REFUNDED_ONCE));
    expect(ledger).toHaveLength(2);
    expect(await timelineOf(t.db, fixture.orderId)).toEqual(
      expect.arrayContaining(['FAILED', 'REFUNDED']),
    );
    const told = [
      { kind: 'ORDER_REFUNDED', refId: fixture.orderId },
      { kind: 'OWNER_ALERT', alert: 'supplierOrderRefunded', refId: fixture.orderId },
    ] as const;
    const heard = () => Promise.all(told.map((job) => t.hasJob(job)));
    expect(await heard()).toEqual([true, true]);
    for (const job of told) await t.dropJob(job);
    await expect(run(t.main, fixture.orderId)).resolves.toBe('REPLAYED');
    expect(await heard()).toEqual([true, true]);
    expect(await ledgerOf(t.db, fixture.orderId)).toHaveLength(2);
  });

  it('two runs learn it at once: one REFUND', async () => {
    const fixture = await gameOrder();
    t.script.set(fixture.orderId, 'SLOW');
    await run(t.main, fixture.orderId);
    const [entry] = paidAtSupplier(fixture.orderId);
    if (entry === undefined) throw new Error('the supplier has no order');
    const spy = jest.spyOn(t.script.gameOrders, 'byId');
    spy.mockReturnValue({ ...entry, doneAtMs: 0, outcome: 'FAILED' });
    try {
      const a = await t.boot({ lockStore: new GrantingLockStore() });
      const b = await t.boot({ lockStore: new GrantingLockStore() });
      const outcomes = await Promise.allSettled([run(a, fixture.orderId), run(b, fixture.orderId)]);
      expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'fulfilled']);
    } finally {
      spy.mockRestore();
    }
    const { order, ledger } = await state(fixture);
    expect(order.status).toBe('REFUNDED');
    expect(ledger).toHaveLength(2);
  });
});
