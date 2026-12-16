import { buildE2eEnv } from '../../config/__tests__/e2e-env';
import { supplierSpentLast24h } from '../supplier-spend';
import { attemptsOf, orderRow } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';
import { GAME_COST_MICRO_USDT, paidGameOrder } from './supplier-order.fixtures';

// D-108 (7) on the real database: the rolling 24 h limit of one supplier. The sum covers every
// SIM_GAMES attempt of the shared test database, so each limit is set relative to what is there.

const t = useFulfillE2e();
const spent = () => supplierSpentLast24h(t.db, 'SIM_GAMES');

const bootWithRoomFor = async (orders: bigint) =>
  t.boot({
    env: {
      ...buildE2eEnv(),
      SUPPLIER_MAX_DAILY_MICRO_USDT: (await spent()) + orders * GAME_COST_MICRO_USDT,
    },
  });

async function gameOrder() {
  const fixture = await paidGameOrder(t.db);
  t.track(fixture.orderId);
  return fixture;
}

it('two orders at once, room for one: one is sent, the other HELD with no attempt', async () => {
  const [a, b] = [await gameOrder(), await gameOrder()];
  const [first, second] = [await bootWithRoomFor(1n), await bootWithRoomFor(1n)];
  // The limit is checked under the supplier's lock: whoever commits second sums the first one too.
  await Promise.all([
    first.service.run(a.orderId, { finalAttempt: false }),
    second.service.run(b.orderId, { finalAttempt: false }),
  ]);
  const rows = await Promise.all([a, b].map((f) => orderRow(t.db, f.orderId)));
  expect(rows.map((row) => row.status).sort()).toEqual(['DELIVERED', 'HELD']);
  const held = [a, b][rows.findIndex((row) => row.status === 'HELD')];
  expect(rows.find((row) => row.status === 'HELD')?.statusReason).toBe('LIMIT_DAILY');
  expect(await attemptsOf(t.db, held?.orderId ?? '')).toEqual([]);
  expect(t.script.gameOrders.all()).toHaveLength(1);
});

it('an unclear attempt counts; one the supplier finally refused does not', async () => {
  const before = await spent();
  const unclear = await gameOrder();
  t.script.set(unclear.orderId, 'UNKNOWN');
  await t.main.service.run(unclear.orderId, { finalAttempt: false });
  expect((await orderRow(t.db, unclear.orderId)).status).toBe('NEEDS_REVIEW');
  expect(await spent()).toBe(before + GAME_COST_MICRO_USDT);

  const refused = await gameOrder();
  t.script.set(refused.orderId, 'SUPPLIER_FAILED');
  await t.main.service.run(refused.orderId, { finalAttempt: false });
  expect((await orderRow(t.db, refused.orderId)).status).toBe('REFUNDED');
  expect(await spent()).toBe(before + GAME_COST_MICRO_USDT);
});
