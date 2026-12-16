import { setTimeout as sleep } from 'node:timers/promises';
import { BUYPIN_PACK, buypinE2e } from './buypin-e2e.harness';
import { GrantingLockStore, useFulfillE2e, type FulfillInstance } from './fulfill-e2e.harness';

// D-108, the whole way: a paid game order, the real core and the real BuyPin adapter. Whatever
// buypin.net answers, it is asked to sell ONCE per order, and money goes back only on the documented
// final status of the order it named.

const OTHER_LIST_PACK = 'pubg-mobile-r2/60uc';

const t = useFulfillE2e();
const b = buypinE2e(t);

const run = (worker: FulfillInstance, { orderId }: { readonly orderId: string }) =>
  worker.service.run(orderId, { finalAttempt: false });

/** What the reconciler's release does to a held order. */
async function requeue({ orderId }: { readonly orderId: string }) {
  await t.db.order.update({ where: { id: orderId }, data: { status: 'QUEUED' } });
}

beforeEach(() => {
  b.shop.price = 1.25;
  b.shop.listDown = false;
  b.shop.balance = 1_000;
  b.alerts.length = 0;
});

it('bought, named by the answer, delivered; a replay and a restarted worker buy nothing', async () => {
  const order = await b.order();
  await expect(run(await b.boot(), order)).resolves.toBe('DONE');
  const { status, attempts, kinds, sold } = await b.state(order);
  expect(status).toBe('DELIVERED');
  expect(sold).toHaveLength(1);
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatchObject({
    adapter: 'BUYPIN',
    status: 'CONFIRMED',
    supplierOrderId: sold[0]?.order_id,
    externalRef: `buypin-${order.orderId}`,
    // 1.25 USD + 2 %
    costMinor: 1_275_000n,
  });
  expect(kinds).toEqual(['PURCHASE']);
  expect(t.executedOnChain()).toBe(0);

  const before = b.shop.purchases;
  await expect(run(await b.boot(), order)).resolves.toBe('REPLAYED');
  expect(b.shop.purchases).toBe(before);
});

it.each(['LOST_ANSWER', 'TAKEN_500', 'STRANGE'] as const)(
  '%s: the order is found in the list by pack, player and time, and delivered; one purchase',
  async (plan) => {
    const order = await b.order();
    b.shop.plans.set(order.player, plan);
    await expect(run(await b.boot(), order)).resolves.toBe('DONE');
    const { status, attempts, kinds, sold } = await b.state(order);
    expect(status).toBe('DELIVERED');
    expect(sold).toHaveLength(1);
    expect(attempts.map((a) => a.supplierOrderId)).toEqual([sold[0]?.order_id]);
    expect(kinds).toEqual(['PURCHASE']);
  },
);

it('a 503 and nothing in the list: a person looks, no refund, never bought again', async () => {
  const order = await b.order();
  b.shop.plans.set(order.player, 'DOWN_503');
  const before = b.shop.purchases;
  await expect(run(await b.boot(), order)).resolves.toBe('DONE');
  await expect(run(await b.boot(), order)).resolves.toBe('REPLAYED');
  const { status, attempts, kinds } = await b.state(order);
  expect(status).toBe('NEEDS_REVIEW');
  expect(attempts.map((a) => [a.status, a.supplierOrderId])).toEqual([['UNKNOWN', null]]);
  expect(kinds).toEqual(['PURCHASE']);
  expect(b.shop.purchases).toBe(before + 1);
});

it('a lost answer and a list that cannot be read: it waits, then finds its order', async () => {
  const order = await b.order();
  b.shop.plans.set(order.player, 'LOST_ANSWER');
  b.shop.listDown = true;
  const worker = await b.boot();
  await expect(run(worker, order)).resolves.toHaveProperty('waitMs');
  expect((await b.state(order)).status).toBe('PROCESSING');
  b.shop.listDown = false;
  await expect(run(worker, order)).resolves.toBe('DONE');
  const { status, sold } = await b.state(order);
  expect(status).toBe('DELIVERED');
  expect(sold).toHaveLength(1);
});

it('a refusal: a person looks; BuyPin’s words and the player are not stored', async () => {
  const order = await b.order();
  b.shop.plans.set(order.player, 'REFUSED');
  await expect(run(await b.boot(), order)).resolves.toBe('DONE');
  const { status, attempts, kinds, sold } = await b.state(order);
  expect(status).toBe('NEEDS_REVIEW');
  expect(kinds).toEqual(['PURCHASE']);
  expect(sold).toHaveLength(0);
  const stored = JSON.stringify(attempts.map(({ request, response }) => [request, response]));
  expect(stored).not.toContain('their words');
  expect(stored).not.toContain(order.player);
});

it.each(['failed', 'refunded'])(
  '%s: refunded once, also by two runs at the same time',
  async (final) => {
    const order = await b.order();
    b.shop.statuses.set(order.player, 'processing');
    await expect(run(await b.boot(), order)).resolves.toHaveProperty('waitMs');
    for (const sold of b.shop.ordersOf(order.player)) sold.status = final;
    const [one, two] = [
      await b.boot({ lockStore: new GrantingLockStore() }),
      await b.boot({ lockStore: new GrantingLockStore() }),
    ];
    await Promise.allSettled([run(one, order), run(two, order)]);
    const { status, kinds, sold } = await b.state(order);
    expect(status).toBe('REFUNDED');
    expect(kinds).toEqual(['PURCHASE', 'REFUND']);
    expect(sold).toHaveLength(1);
  },
);

it('a status nobody knows is still in progress: no delivery, no refund, in the end a person', async () => {
  const order = await b.order();
  b.shop.statuses.set(order.player, 'partially_done');
  await expect(run(await b.boot(), order)).resolves.toHaveProperty('waitMs');
  const impatient = await b.boot({ fulfillTiming: { supplierConfirmTimeoutMs: 1 } });
  await expect(run(impatient, order)).resolves.toBe('DONE');
  const { status, reason, kinds } = await b.state(order);
  expect([status, reason]).toEqual(['NEEDS_REVIEW', 'CONFIRM_TIMEOUT']);
  expect(kinds).toEqual(['PURCHASE']);
});

it('two runs at once, the order lock out of the way: one purchase', async () => {
  const order = await b.order();
  const workers = [
    await b.boot({ lockStore: new GrantingLockStore() }),
    await b.boot({ lockStore: new GrantingLockStore() }),
  ];
  const before = b.shop.purchases;
  await Promise.allSettled(workers.map((worker) => run(worker, order)));
  expect(b.shop.purchases).toBe(before + 1);
  expect((await b.state(order)).attempts).toHaveLength(1);
});

it('the price rose over the locked ceiling: held, nothing is bought', async () => {
  const order = await b.order();
  b.shop.price = 1.6;
  const before = b.shop.purchases;
  await expect(run(await b.boot(), order)).resolves.toBe('DONE');
  const { status, reason, attempts } = await b.state(order);
  expect([status, reason]).toEqual(['HELD', 'PRICE_ABOVE_MAX']);
  expect(attempts.filter((a) => a.status !== 'FAILED')).toEqual([]);
  expect(b.shop.purchases).toBe(before);
});

// The list names the pack, not the game it was bought in: the same pack id from the other PUBG list
// is a rival too.
it.each([
  ['the same pack', BUYPIN_PACK],
  ['the same pack of the other PUBG list', OTHER_LIST_PACK],
])(
  'two customers top up one player with %s, both answers lost: nobody guesses',
  async (_n, pack) => {
    const first = await b.order();
    const second = await b.order(first.player, pack);
    b.shop.plans.set(first.player, 'LOST_ANSWER');
    b.shop.listDown = true;
    const worker = await b.boot({ fulfillTiming: { supplierReadPauseMs: 1 } });
    for (const order of [first, second]) {
      await sleep(5);
      await expect(run(worker, order)).resolves.toHaveProperty('waitMs');
    }
    b.shop.listDown = false;
    await sleep(50);
    for (const order of [first, second]) {
      await expect(run(worker, order)).resolves.toBe('DONE');
      const { status, kinds } = await b.state(order);
      expect(status).toBe('NEEDS_REVIEW');
      expect(kinds).toEqual(['PURCHASE']);
    }
    expect(b.shop.ordersOf(first.player)).toHaveLength(2);
  },
);

// Audit L-1: here the list shows ONE order, so only the rival rule keeps the second customer from
// getting the first one's.
it('the first answer is lost, the second order is never taken: the one in the list is nobody’s guess', async () => {
  const first = await b.order();
  const second = await b.order(first.player, OTHER_LIST_PACK);
  const worker = await b.boot({ fulfillTiming: { supplierReadPauseMs: 1 } });
  b.shop.plans.set(first.player, 'LOST_ANSWER');
  b.shop.listDown = true;
  await expect(run(worker, first)).resolves.toHaveProperty('waitMs');
  b.shop.plans.set(first.player, 'DOWN_503');
  b.shop.listDown = false;
  await sleep(20);
  await expect(run(worker, second)).resolves.toBe('DONE');
  const { status, attempts, kinds, sold } = await b.state(second);
  expect(sold).toHaveLength(1);
  expect(status).toBe('NEEDS_REVIEW');
  expect(attempts.map((a) => a.supplierOrderId)).toEqual([null]);
  expect(kinds).toEqual(['PURCHASE']);
});

it('an order of ours shown as another pack: the list is not read as "not there"', async () => {
  const [known, lost] = [await b.order(), await b.order()];
  const worker = await b.boot({ fulfillTiming: { supplierReadPauseMs: 1 } });
  await expect(run(worker, known)).resolves.toBe('DONE');
  const [row] = b.shop.ordersOf(known.player);
  if (row === undefined) throw new Error('nothing was sold');
  // Their list names packs by a number of its own.
  const shown = b.shop.orders.indexOf(row);
  b.shop.orders[shown] = { ...row, product_id: '8841' };
  b.shop.plans.set(lost.player, 'DOWN_503');
  try {
    await expect(run(worker, lost)).resolves.toHaveProperty('waitMs');
    expect((await b.state(lost)).status).toBe('PROCESSING');
  } finally {
    b.shop.orders[shown] = row;
  }
  await sleep(20);
  await expect(run(worker, lost)).resolves.toBe('DONE');
  expect((await b.state(lost)).status).toBe('NEEDS_REVIEW');
});

describe('what would be refused is not sent', () => {
  it('the balance does not cover it: HELD without an attempt, the owner told; topped up: bought', async () => {
    const order = await b.order();
    // Over the minimum of the account watch, under 1.25 USD.
    b.shop.balance = 1.2;
    const worker = await b.boot();
    const before = b.shop.purchases;
    await expect(run(worker, order)).rejects.toThrow('the balance does not cover');
    await expect(worker.service.run(order.orderId, { finalAttempt: true })).resolves.toBe('DONE');
    const { status, reason, attempts, kinds } = await b.state(order);
    expect([status, reason]).toEqual(['HELD', 'NO_ADAPTER']);
    expect(attempts).toEqual([]);
    expect(kinds).toEqual(['PURCHASE']);
    expect(b.shop.purchases).toBe(before);
    expect(b.alerts).toEqual(['supplierLowBalance BUYPIN']);

    b.shop.balance = 50;
    await requeue(order);
    await expect(run(await b.boot(), order)).resolves.toBe('DONE');
    expect((await b.state(order)).status).toBe('DELIVERED');
  });

  it.each([
    ['a refused key stops the next order at once', 'FORBIDDEN', 1, 'AUTH'],
    ['three refused customers stop the fourth', 'REFUSED', 3, 'PURCHASE'],
    ['three unanswered customers stop the fourth (D-1)', 'HTML_403', 3, 'PURCHASE'],
  ] as const)('%s: HELD, not NEEDS_REVIEW', async (_name, plan, costs, cause) => {
    const worker = await b.boot();
    const before = b.shop.purchases;
    for (let i = 0; i < costs; i += 1) {
      const order = await b.order();
      b.shop.plans.set(order.player, plan);
      await expect(run(worker, order)).resolves.toBe('DONE');
      expect((await b.state(order)).status).toBe('NEEDS_REVIEW');
    }
    // The router has just heard that the adapter is healthy, and must forget it.
    const next = await b.order();
    await expect(run(worker, next)).resolves.toBe('DONE');
    const { status, reason, attempts } = await b.state(next);
    expect([status, reason]).toEqual(['HELD', 'NO_ADAPTER']);
    expect(attempts).toEqual([]);
    expect(b.shop.purchases).toBe(before + costs);
    expect(b.alerts).toEqual([`supplierAdapterDown BUYPIN_${cause}`]);
  });
});
