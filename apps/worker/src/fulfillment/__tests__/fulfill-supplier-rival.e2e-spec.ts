import { simulatedGamesRef } from '../../adapters/simulator/simulated-games.adapter';
import { SupplierOrdersRepository } from '../supplier-orders.repository';
import { attemptsOf, orderRow } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';
import { paidGameOrder, playerId } from './supplier-order.fixtures';

// D-108 (3), review MAJOR 1: whose is the one order in the supplier's list? Ours only when no other
// attempt of ours without an id could own it just as well: the same player by the confirmed form
// values, whatever handle we hold for him and however old that other attempt is.

const t = useFulfillE2e();

async function gameOrder(player: string, providerRef?: string) {
  const fixture = await paidGameOrder(t.db, player, providerRef);
  t.track(fixture.orderId);
  return fixture;
}
const paidAtSupplier = (orderId: string) =>
  t.script.gameOrders.all().filter((order) => order.ourRef === simulatedGamesRef(orderId));

it('the other order holds a handle of another adapter: its supplier order is not taken for ours', async () => {
  const player = playerId();
  const ours = await gameOrder(player);
  const other = await gameOrder(player, `OTHER_GAMES:${player}`);
  for (const fixture of [ours, other]) t.script.set(fixture.orderId, 'LATE_ID');
  t.script.gameOrders.lateIdMs = 60_000;
  const worker = await t.boot({ fulfillTiming: { supplierLookupSettleMs: 60_000 } });

  // Ours dies after its SENDING commit, before the POST: the supplier never hears of it.
  worker.hooks.afterSendingFn = () => Promise.reject(new Error('killed'));
  await expect(worker.service.run(ours.orderId, { finalAttempt: false })).rejects.toThrow('killed');
  worker.hooks.afterSendingFn = () => Promise.resolve();
  // The other one is really sent, and its id is not known yet.
  await expect(worker.service.run(other.orderId, { finalAttempt: false })).resolves.toHaveProperty(
    'waitMs',
  );

  const spy = jest.spyOn(t.script.gameOrders, 'listed');
  spy.mockImplementation(() => paidAtSupplier(other.orderId));
  try {
    await expect(worker.service.run(ours.orderId, { finalAttempt: false })).resolves.toBe('DONE');
  } finally {
    spy.mockRestore();
  }
  expect(paidAtSupplier(ours.orderId)).toHaveLength(0);
  expect(paidAtSupplier(other.orderId)).toHaveLength(1);
  expect((await orderRow(t.db, ours.orderId)).status).toBe('NEEDS_REVIEW');
  expect((await attemptsOf(t.db, ours.orderId))[0]?.supplierOrderId).toBeNull();
});

describe('hasRival', () => {
  const HOUR = 3_600_000;

  /** An order whose attempt was committed and whose worker died before the POST. */
  async function nameless(player: string, providerRef?: string) {
    const fixture = await gameOrder(player, providerRef);
    t.main.hooks.afterSendingFn = () => Promise.reject(new Error('killed'));
    await expect(t.main.service.run(fixture.orderId, { finalAttempt: false })).rejects.toThrow();
    const [attempt] = await attemptsOf(t.db, fixture.orderId);
    if (attempt === undefined) throw new Error('no attempt');
    return { orderId: fixture.orderId, attempt };
  }
  type Nameless = Awaited<ReturnType<typeof nameless>>;

  /** Asked as if our attempt had been committed \`laterMs\` after the other one. */
  const rivalOf = ({ orderId, attempt }: Nameless, laterMs = 0) =>
    t.main.moduleRef.get(SupplierOrdersRepository).hasRival(orderId, {
      id: attempt.id,
      adapter: attempt.adapter,
      createdAt: new Date(attempt.createdAt.getTime() + laterMs),
    });

  it('an open attempt is a rival at any age; a closed one only around the same time', async () => {
    const player = playerId();
    const other = await nameless(player);
    const ours = await nameless(player);
    expect(await rivalOf(ours)).toBe(true);
    expect(await rivalOf(ours, 48 * HOUR)).toBe(true);
    await t.db.fulfillmentAttempt.update({
      where: { id: other.attempt.id },
      data: { status: 'FAILED', error: 'review resolved: MANUAL' },
    });
    expect(await rivalOf(ours)).toBe(true);
    expect(await rivalOf(ours, 48 * HOUR)).toBe(false);
  });

  it('another player is none', async () => {
    await nameless(playerId());
    expect(await rivalOf(await nameless(playerId()))).toBe(false);
  });
});
