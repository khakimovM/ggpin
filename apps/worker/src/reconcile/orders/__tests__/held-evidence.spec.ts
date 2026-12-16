import type { FulfillmentAdapter } from '../../../adapters/fulfillment-adapter';
import { buildTestEnv } from '../../../config/__tests__/test-env';
import type { AdapterRouter } from '../../../fulfillment/adapter-router';
import type { FulfillTiming } from '../../../fulfillment/fulfill-tokens';
import { SupplierPause } from '../../../fulfillment/supplier-pause';
import { HeldEvidence } from '../held-evidence';
import type { HeldOrder } from '../held-order';
import type { HeldSourcesRepository } from '../held-sources.repository';

// The route of a held GAME order is asked exactly as the run asks it: only the supplier whose code
// priced the order, and whether that supplier is left alone now (audit Y-4).

const ORDER = {
  id: 'o1',
  productId: 'p1',
  providerRef: 'BUYPIN:pubg-mobile/512345678',
  costCurrency: 'USDT',
  costMinor: 900_000n,
  maxCostMinor: 990_000n,
  createdAt: new Date(0),
  lastAttempt: null,
} as unknown as HeldOrder;

function setup(affords?: (costMinor: bigint) => boolean, keyed = false) {
  const adapter = { code: 'BUYPIN', affords, ...(keyed ? {} : { supplierOrders: {} }) };
  const customerReviewsFull = jest.fn((..._args: unknown[]) => Promise.resolve(true));
  const pick = jest.fn((..._args: unknown[]) =>
    Promise.resolve(adapter as unknown as FulfillmentAdapter),
  );
  const sources = {
    pricedBy: () => Promise.resolve('BUYPIN'),
    freshCost: () => Promise.resolve(null),
    supplierSpentLast24h: () => Promise.resolve(0n),
    customerReviewsFull,
  } as unknown as HeldSourcesRepository;
  const pause = new SupplierPause({ supplierReadPauseMs: 60_000 } as unknown as FulfillTiming);
  pause['logger'].warn = jest.fn();
  const router = { pick } as unknown as AdapterRouter;
  const wallet = null as unknown as ConstructorParameters<typeof HeldEvidence>[3];
  return {
    evidence: new HeldEvidence(sources, router, buildTestEnv(), wallet, pause),
    pause,
    pick,
    customerReviewsFull,
  };
}

it('only the supplier that priced the order is picked, and its pause is part of the route', async () => {
  const { evidence, pause, pick } = setup();
  expect((await evidence.of(ORDER, 1_000))?.route).toMatchObject({
    picked: 'BUYPIN',
    paused: false,
  });
  expect(pick).toHaveBeenCalledWith('p1', null, 'BUYPIN', 'USDT', 'BUYPIN');
  pause.sendUnclear('BUYPIN');
  expect((await evidence.of(ORDER, 1_000))?.route).toMatchObject({ paused: true });
});

it('held until our balance at the supplier covers it: not released only to be held again', async () => {
  let balance = 1_099_999n;
  const { evidence } = setup((costMinor) => costMinor <= balance);
  const refused = { adapter: 'BUYPIN', costMinor: 1_100_000n };
  const order = { ...ORDER, lastAttempt: refused } as HeldOrder;
  // The order's own cost, and the higher one it was last refused at.
  expect((await evidence.of(ORDER, 1_000))?.route.paused).toBe(false);
  expect((await evidence.of(order, 1_000))?.route.paused).toBe(true);
  balance = 1_100_000n;
  expect((await evidence.of(order, 1_000))?.route.paused).toBe(false);
});

it("the customer's unresolved orders are counted as the SENDING commit does (E-1)", async () => {
  const { evidence, customerReviewsFull } = setup();
  expect((await evidence.of(ORDER, 1_000))?.route.customerReviews).toBe(true);
  expect(customerReviewsFull).toHaveBeenCalledWith('BUYPIN', 'o1');
  const keyed = setup(undefined, true);
  expect((await keyed.evidence.of(ORDER, 1_000))?.route.customerReviews).toBe(false);
  expect(keyed.customerReviewsFull).not.toHaveBeenCalled();
});
