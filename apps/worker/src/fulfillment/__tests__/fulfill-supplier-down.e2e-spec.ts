import { simulatedGamesRef } from '../../adapters/simulator/simulated-games.adapter';
import { pinChain } from '../../ton/__tests__/ton-e2e.harness';
import { attemptsOf, orderRow } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';
import { paidGameOrder } from './supplier-order.fixtures';

// D-108 (audit L-1, minor 5): the supplier left a `send` unclear. New game orders wait before
// anything is committed or sent, Stars goes on, and what the supplier said is kept for a person.

const t = useFulfillE2e();

async function gameOrder() {
  const fixture = await paidGameOrder(t.db);
  t.track(fixture.orderId);
  return fixture;
}

it('the next game order waits with no attempt, Stars is delivered, then the game order is sent once', async () => {
  // The unclear order is looked up at once (reads go on during a send pause) and, as its list may
  // lag, again later: the answered list does not let the next order in (Y-3).
  const worker = await t.boot({
    fulfillTiming: { supplierReadPauseMs: 2_000, supplierLookupSettleMs: 60_000 },
  });
  const run = (orderId: string) => worker.service.run(orderId, { finalAttempt: false });
  const [unclear, next] = [await gameOrder(), await gameOrder()];
  t.script.set(unclear.orderId, 'UNKNOWN');
  await expect(run(unclear.orderId)).resolves.toHaveProperty('waitMs');

  const step = await run(next.orderId);
  expect(step).toHaveProperty('waitMs');
  expect((step as { waitMs: number }).waitMs).toBeLessThanOrEqual(2_000);
  expect(await attemptsOf(t.db, next.orderId)).toEqual([]);
  expect((await orderRow(t.db, next.orderId)).status).toBe('PROCESSING');

  pinChain(t.gateway, 0);
  const stars = await t.order();
  await expect(run(stars.orderId)).resolves.toBe('DONE');
  expect((await orderRow(t.db, stars.orderId)).status).toBe('DELIVERED');

  await new Promise((resolve) => setTimeout(resolve, 2_000));
  await expect(run(next.orderId)).resolves.toBe('DONE');
  expect((await orderRow(t.db, next.orderId)).status).toBe('DELIVERED');
  const ref = simulatedGamesRef(next.orderId);
  expect(t.script.gameOrders.all().filter((order) => order.ourRef === ref)).toHaveLength(1);
});

it('what the unclear send said stays on the attempt, also after the order went to review', async () => {
  const fixture = await gameOrder();
  t.script.set(fixture.orderId, 'UNKNOWN');
  await t.main.service.run(fixture.orderId, { finalAttempt: false });
  expect((await orderRow(t.db, fixture.orderId)).status).toBe('NEEDS_REVIEW');
  const [attempt] = await attemptsOf(t.db, fixture.orderId);
  expect(attempt?.response).toMatchObject({
    sendAnswer: { kind: 'UNKNOWN', detail: 'simulated: sent, no answer' },
  });
});
