import { SIMULATOR_SCRIPT } from '../../../fulfillment/adapter-registry';
import type { SimulatorScript } from '../../../adapters/simulator/simulator-script';
import { simulatedGamesRef } from '../../../adapters/simulator/simulated-games.adapter';
import { AttemptsRepository } from '../../../fulfillment/attempts.repository';
import { OrderStateRepository } from '../../../fulfillment/order-state.repository';
import { SupplierOrdersRepository } from '../../../fulfillment/supplier-orders.repository';
import {
  GAME_COST_MICRO_USDT,
  GAME_PRICE_TIYIN,
  paidGameOrder,
} from '../../../fulfillment/__tests__/supplier-order.fixtures';
import { countsOf, useReconcileE2e, type Reconciler } from './reconcile-e2e.harness';

// D-108 (4) on the real database: an order in NEEDS_REVIEW whose supplier answers late. The
// reconciler asks about the stored id and resolves through `resolveNeedsReview`: the wallet, the
// ledger, the audit row and the SQL guards are the real ones.

const r = useReconcileE2e();

/** A game order that timed out: its attempt UNKNOWN, with or without the supplier's id. */
async function inReview(rec: Reconciler, outcome: 'COMPLETED' | 'FAILED', named = true) {
  const get = { strict: false };
  const orders = rec.moduleRef.get(OrderStateRepository, get);
  const attempts = rec.moduleRef.get(AttemptsRepository, get);
  const supplier = rec.moduleRef.get(SupplierOrdersRepository, get);
  const script = rec.moduleRef.get<SimulatorScript>(SIMULATOR_SCRIPT, get);
  const fixture = await paidGameOrder(r.t.db);
  r.orders.add(fixture.orderId);
  await orders.advance(fixture.orderId, 'PAID');
  await orders.advance(fixture.orderId, 'QUEUED');
  const created = await attempts.createSending({
    orderId: fixture.orderId,
    attemptNo: 1,
    adapter: 'SIM_GAMES',
    request: {},
    externalRef: simulatedGamesRef(fixture.orderId),
    costMinor: GAME_COST_MICRO_USDT,
    purchaseTiyin: -GAME_PRICE_TIYIN,
    tonPayloadHash: null,
    supplierDailyMaxMicroUsdt: null,
    countsCustomerReviews: true,
  });
  if (created.kind !== 'CREATED') throw new Error(`no attempt: ${created.kind}`);
  const entry = script.gameOrders.add({
    ourRef: simulatedGamesRef(fixture.orderId),
    supplierSku: 'sim/86',
    playerId: fixture.player,
    zone: null,
    createdAtMs: Date.now(),
    listedAtMs: 0,
    doneAtMs: 0,
    outcome,
  });
  if (named) {
    const bound = await supplier.bind(fixture.orderId, created.attempt.id, entry.id, {});
    expect(bound).toBe('BOUND');
  }
  await attempts.toReview(fixture.orderId, created.attempt.id, 'CONFIRM_TIMEOUT');
  return { ...fixture, attemptId: created.attempt.id };
}

it('completed later: DELIVERED by the reconciler, one audit row, no money moves', async () => {
  const rec = await r.boot();
  const fixture = await inReview(rec, 'COMPLETED');
  expect(countsOf(await rec.service.tick(), 'review')).toEqual({ delivered: 1 });
  const { order, ledger, audits } = await r.moneyOf(fixture.orderId);
  expect(order.status).toBe('DELIVERED');
  expect(ledger.map((e) => e.kind)).toEqual(['PURCHASE']);
  expect(audits).toHaveLength(1);
});

it('failed later: refunded exactly once, also by two reconcilers at once', async () => {
  const a = await r.boot({ grantingLock: true });
  const fixture = await inReview(a, 'FAILED');
  const b = await r.boot({ grantingLock: true });
  // The second process asks the same supplier.
  const books = [a, b].map((x) =>
    x.moduleRef.get<SimulatorScript>(SIMULATOR_SCRIPT, { strict: false }),
  );
  for (const order of books[0]?.gameOrders.all() ?? []) books[1]?.gameOrders.add(order);
  await Promise.all([a.service.tick(), b.service.tick()]);
  await a.service.tick();
  const { order, ledger, audits } = await r.moneyOf(fixture.orderId);
  expect(order.status).toBe('REFUNDED');
  expect(ledger.map((e) => e.kind)).toEqual(['PURCHASE', 'REFUND']);
  expect(audits).toHaveLength(1);
  const attempt = await r.t.db.fulfillmentAttempt.findUniqueOrThrow({
    where: { id: fixture.attemptId },
  });
  expect(attempt.status).toBe('FAILED');
});

it('over the daily cap of such refunds: rolled back, the owner told; refunded when there is room', async () => {
  const full = await r.boot({ env: { SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT: 1n } });
  const fixture = await inReview(full, 'FAILED');
  expect(countsOf(await full.service.tick(), 'review')).toEqual({ refundCapped: 1 });
  const capped = await r.moneyOf(fixture.orderId);
  expect(capped.order.status).toBe('NEEDS_REVIEW');
  expect(capped.ledger.map((e) => e.kind)).toEqual(['PURCHASE']);
  expect(capped.audits).toHaveLength(0);
  const open = { where: { id: fixture.attemptId } };
  expect((await r.t.db.fulfillmentAttempt.findUniqueOrThrow(open)).status).toBe('UNKNOWN');
  const alert = { kind: 'OWNER_ALERT', alert: 'supplierRefundLimit' } as const;
  expect(await r.hasJob({ ...alert, refId: fixture.orderId })).toBe(true);

  const roomy = await r.boot();
  const bookOf = (rec: Reconciler) =>
    rec.moduleRef.get<SimulatorScript>(SIMULATOR_SCRIPT, { strict: false }).gameOrders;
  for (const order of bookOf(full).all()) bookOf(roomy).add(order);
  expect(countsOf(await roomy.service.tick(), 'review')).toEqual({ refunded: 1 });
  const { order, ledger, audits } = await r.moneyOf(fixture.orderId);
  expect(order.status).toBe('REFUNDED');
  expect(ledger.map((e) => e.kind)).toEqual(['PURCHASE', 'REFUND']);
  expect(audits).toHaveLength(1);
});

it('without the supplier id nothing is ever concluded: the order stays with the owner', async () => {
  const rec = await r.boot();
  const fixture = await inReview(rec, 'FAILED', false);
  expect(countsOf(await rec.service.tick(), 'review')).toEqual({ 'skip:NO_TRANSFER': 1 });
  const { order, ledger } = await r.moneyOf(fixture.orderId);
  expect(order.status).toBe('NEEDS_REVIEW');
  expect(ledger.map((e) => e.kind)).toEqual(['PURCHASE']);
});
