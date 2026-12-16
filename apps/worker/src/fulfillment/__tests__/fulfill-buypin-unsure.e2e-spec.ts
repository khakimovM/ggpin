import { setTimeout as sleep } from 'node:timers/promises';
import { AttemptsRepository } from '../attempts.repository';
import { SEND_WITHIN_MS, TOO_OLD_NOTE } from '../fulfill-supplier-order.runner';
import { SupplierOrdersRepository } from '../supplier-orders.repository';
import { buypinE2e } from './buypin-e2e.harness';
import { useFulfillE2e } from './fulfill-e2e.harness';

// What an operator can rely on before refunding a game order by hand (audit D-3, D-4): "nothing was
// sent" only where that is known, and never "it is not in BuyPin's list" from a list that is not ours.

const t = useFulfillE2e();
const b = buypinE2e(t);

// An attempt's createdAt is immutable in the database, so the clock that is read moves instead.
afterEach(() => jest.restoreAllMocks());

it('a process that slept after its SENDING commit sends nothing, and the history says so', async () => {
  const order = await b.order();
  const worker = await b.boot();
  jest.spyOn(worker.moduleRef.get(AttemptsRepository), 'ageMs').mockResolvedValue(SEND_WITHIN_MS);
  const before = b.shop.purchases;
  await expect(worker.service.run(order.orderId, { finalAttempt: false })).resolves.toBe('DONE');
  expect(b.shop.purchases).toBe(before);
  const { status, attempts, kinds } = await b.state(order);
  expect(status).toBe('NEEDS_REVIEW');
  expect(attempts).toMatchObject([
    { status: 'UNKNOWN', supplierOrderId: null, response: { supplier: { send: 'TOO_OLD' } } },
  ]);
  expect(kinds).toEqual(['PURCHASE']);
  // `events[].note` of the admin order page.
  const { orderId } = order;
  const event = await t.db.orderEvent.findFirst({ where: { orderId, to: 'NEEDS_REVIEW' } });
  expect(event?.note).toBe(TOO_OLD_NOTE);
});

it('a list without any of our orders says nothing about the lost one', async () => {
  const [known, lost] = [await b.order(), await b.order()];
  const worker = await b.boot({ fulfillTiming: { supplierReadPauseMs: 1 } });
  const run = (orderId: string) => worker.service.run(orderId, { finalAttempt: false });
  await expect(run(known.orderId)).resolves.toBe('DONE');
  const inTenMinutes = new Date(Date.now() + 10 * 60_000);
  jest
    .spyOn(worker.moduleRef.get(SupplierOrdersRepository), 'databaseNow')
    .mockResolvedValue(inTenMinutes);
  b.shop.plans.set(lost.player, 'DOWN_503');
  // Another shop's list, or a filter that means something else.
  const ours = b.shop.orders.splice(0);
  await expect(run(lost.orderId)).resolves.toHaveProperty('waitMs');
  expect((await b.state(lost)).status).toBe('PROCESSING');

  b.shop.orders.push(...ours);
  await sleep(20);
  await expect(run(lost.orderId)).resolves.toBe('DONE');
  expect((await b.state(lost)).status).toBe('NEEDS_REVIEW');
});
