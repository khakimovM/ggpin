import { BuypinOrders } from '../../adapters/buypin/buypin-orders';
import { BuypinAdapter } from '../../adapters/buypin/buypin.adapter';
import { BUYPIN_PACK, buypinE2e } from './buypin-e2e.harness';
import { useFulfillE2e } from './fulfill-e2e.harness';

// Audit E-1 with the real BuyPin adapter: BuyPin answers a bad player id with a clear 422, which ends
// the core's send pause. The same customer cannot go on buying reviews with it.

const t = useFulfillE2e();
const b = buypinE2e(t);

afterEach(() => jest.restoreAllMocks());

it('a customer whose player id BuyPin refuses is asked for twice, never a third time', async () => {
  const worker = await b.boot();
  const run = (orderId: string) => worker.service.run(orderId, { finalAttempt: false });
  const first = await b.order();
  b.shop.plans.set(first.player, 'REFUSED');
  const again = () => b.order(first.player, BUYPIN_PACK, first.userId);
  const before = b.shop.purchases;
  for (const order of [first, await again()]) {
    await expect(run(order.orderId)).resolves.toBe('DONE');
    expect((await b.state(order)).status).toBe('NEEDS_REVIEW');
  }
  expect(b.shop.purchases).toBe(before + 2);
  const third = await again();
  // No price, no balance, no request token: the others' purchases do not wait for this order (F-1).
  const asked = [
    jest.spyOn(BuypinAdapter.prototype, 'prepare'),
    jest.spyOn(BuypinOrders.prototype, 'reserve'),
  ];
  await expect(run(third.orderId)).resolves.toBe('DONE');
  expect(await b.state(third)).toMatchObject({
    status: 'HELD',
    reason: 'NO_ADAPTER',
    attempts: [],
    kinds: ['PURCHASE'],
  });
  expect(b.shop.purchases).toBe(before + 2);
  expect(asked.map((spy) => spy.mock.calls.length)).toEqual([0, 0]);

  // Everybody else goes on buying.
  const other = await b.order();
  await expect(run(other.orderId)).resolves.toBe('DONE');
  expect((await b.state(other)).status).toBe('DELIVERED');
  expect(asked.map((spy) => spy.mock.calls.length)).toEqual([1, 1]);
});
