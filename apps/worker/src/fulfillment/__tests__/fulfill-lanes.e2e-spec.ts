import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Queue, Worker } from 'bullmq';
import { pinChain } from '../../ton/__tests__/ton-e2e.harness';
import { FULFILL_ORDER_CONCURRENCY, FulfillLanes } from '../fulfill-lanes';
import { FulfillOrderProcessor } from '../fulfill-order.processor';
import { buypinE2e } from './buypin-e2e.harness';
import { orderRow } from './fulfill-e2e.fixtures';
import { useFulfillE2e, type FulfillInstance } from './fulfill-e2e.harness';

// Audit Y-3 with a real BullMQ Worker: a game supplier that takes its time keeps neither Stars nor
// Premium waiting, and payouts of the one hot wallet stay strictly one at a time.

const t = useFulfillE2e();
const b = buypinE2e(t);

/** The consumer as production opens it, on a queue of its own. */
function consume(worker: FulfillInstance) {
  const connection = { url: t.env.REDIS_URL };
  const name = `fulfill-lanes-${randomUUID()}`;
  const lanes = new FulfillLanes();
  const processor = new FulfillOrderProcessor(worker.service, worker.enqueuer, lanes);
  const queue = new Queue(name, { connection });
  const consumer = new Worker(name, (job, token) => processor.process(job, token), {
    connection,
    concurrency: FULFILL_ORDER_CONCURRENCY,
  });
  const close = async () => {
    await consumer.close();
    await queue.obliterate({ force: true });
    await queue.close();
  };
  const add = (orderId: string) => queue.add('fulfill', { orderId }, { jobId: orderId });
  /** SIGTERM as Nest does it: `onModuleDestroy` everywhere, then the BullMQ workers are closed. */
  const stop = async () => {
    lanes.onModuleDestroy();
    await consumer.close();
  };
  return { queue, add, close, stop };
}

const statusOf = async (orderId: string) => (await orderRow(t.db, orderId)).status;

async function until(done: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > end) throw new Error('waited too long');
    await sleep(50);
  }
}
const delivered = (orderId: string) => until(async () => (await statusOf(orderId)) === 'DELIVERED');

it('a purchase BuyPin answers slowly: Stars is delivered meanwhile, the next game order steps aside', async () => {
  pinChain(t.gateway, 0);
  let letAnswer: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (letAnswer = resolve));
  b.shop.beforeAnswer = () => held;
  const [game, nextGame, stars] = [await b.order(), await b.order(), await t.order()];
  const { queue, add, close } = consume(await b.boot());
  try {
    await add(game.orderId);
    await until(() => Promise.resolve(b.shop.ordersOf(game.player).length === 1));
    await add(nextGame.orderId);
    await until(async () => (await queue.getJobState(nextGame.orderId)) === 'delayed');
    await add(stars.orderId);
    await delivered(stars.orderId);
    expect(await statusOf(game.orderId)).toBe('PROCESSING');
    expect(b.shop.ordersOf(nextGame.player)).toHaveLength(0);

    letAnswer();
    await delivered(game.orderId);
    await delivered(nextGame.orderId);
    expect(b.shop.ordersOf(game.player)).toHaveLength(1);
    expect(b.shop.ordersOf(nextGame.player)).toHaveLength(1);
  } finally {
    letAnswer();
    b.shop.beforeAnswer = () => Promise.resolve();
    await close();
  }
});

it('three Stars orders at once: never two runs at a time, each paid once', async () => {
  pinChain(t.gateway, 0);
  const worker = await b.boot();
  let [running, most] = [0, 0];
  const real = worker.service.run.bind(worker.service);
  jest.spyOn(worker.service, 'run').mockImplementation(async (orderId, options) => {
    most = Math.max(most, (running += 1));
    try {
      return await real(orderId, options);
    } finally {
      running -= 1;
    }
  });
  const orders = [await t.order(), await t.order(), await t.order()];
  const { add, close } = consume(worker);
  try {
    await Promise.all(orders.map(({ orderId }) => add(orderId)));
    for (const { orderId } of orders) await delivered(orderId);
    expect(most).toBe(1);
    expect(t.executedOnChain()).toBe(3);
  } finally {
    await close();
  }
});

it('SIGTERM while a payout runs: the one that waits for its turn pays nothing and goes to the next process', async () => {
  pinChain(t.gateway, 0);
  const worker = await b.boot();
  const real = worker.service.run.bind(worker.service);
  let letFirstGo: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (letFirstGo = resolve));
  const started: string[] = [];
  jest.spyOn(worker.service, 'run').mockImplementation(async (orderId, options) => {
    started.push(orderId);
    if (started.length === 1) await gate;
    return real(orderId, options);
  });
  const lane = jest.spyOn(worker.service, 'laneOf');
  const orders = [await t.order(), await t.order(), await t.order()];
  const [first, second, third] = orders.map(({ orderId }) => orderId);
  const { queue, add, close, stop } = consume(worker);
  const states = () => Promise.all(orders.map(({ orderId }) => queue.getJobState(orderId)));
  const paidBefore = t.executedOnChain();
  try {
    // One after the other: jobs that come together enter the lane in either order.
    await add(first ?? '');
    await until(() => Promise.resolve(started.length === 1));
    await add(second ?? '');
    await add(third ?? '');
    await until(async () => (await states()).join() === 'active,active,waiting');
    // Not only taken by the consumer: the second one waits in the lane.
    await until(() => Promise.resolve(lane.mock.calls.length === 2));
    await Promise.all(lane.mock.results.map(({ value }): unknown => value));
    await sleep(20);
    const stopped = stop();
    await sleep(100);
    letFirstGo();
    await stopped;
    expect(started).toEqual([first]);
    expect(await states()).toEqual(['completed', 'delayed', 'waiting']);
    expect(t.executedOnChain()).toBe(paidBefore + 1);
    // Its run never began: not even its first transition.
    expect(await statusOf(second ?? '')).toBe('PAID');
    // No attempt of the job was used up, so the next process has all five.
    for (const id of [second, third]) {
      expect((await queue.getJob(id ?? ''))?.attemptsMade).toBe(0);
    }
  } finally {
    letFirstGo();
    await close();
  }
});

it('a Stars order paid in USDT (the backup seller) still takes the PAYOUT lane; a game does not', async () => {
  const worker = await b.boot();
  const [stars, game] = [await t.order(), await b.order()];
  const lanes = () =>
    Promise.all([stars, game].map(({ orderId }) => worker.service.laneOf(orderId)));
  expect(await lanes()).toEqual(['PAYOUT', 'SUPPLIER']);
  const usdt = await b.order();
  expect(await worker.service.laneOf(usdt.orderId)).toBe('SUPPLIER');
  await t.db.product.update({
    where: { id: usdt.productId },
    data: { deliveryType: 'TG_USERNAME' },
  });
  expect(await worker.service.laneOf(usdt.orderId)).toBe('PAYOUT');
});
