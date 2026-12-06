import { beforeEach, describe, expect, it } from 'vitest';
import { deliverQuarantinedOrder, transitionOrder } from '../src/index';
import { resolveNeedsReviewAt } from '../src/orders/needs-review-resolve';
import { createQuote } from './factories';
import { NOW, OPERATOR, RECONCILER, orderIn, tonTxProof } from './order-fixtures';
import { asRole, failure, type Tx } from './production-roles';
import { QUARANTINE_OPERATOR, quarantineNow } from './quarantine-fixtures';
import {
  BONUS_OF_FACTORY_ORDER,
  COINS_OF_FACTORY_ORDER,
  deliverByTransition,
  inviterAndBuyer,
  processingOrder,
  reviewOrderOf,
  rewardOf,
  setPromoSettings,
} from './reward-fixtures';

// Phase 10 S3 (D-79) meets the production roles of P11-S6 (deploy/postgres/grants.sql, merge of
// main 2026-12-06): every role that delivers an order grants the delivery rewards in that same
// transaction, so it must be able to write them. The decision row, the cashback EARN and the
// inviter's REFERRAL_BONUS are checked inside the role's transaction, then the commit-time guards
// run (SET CONSTRAINTS ALL IMMEDIATE) and everything rolls back.

beforeEach(() => setPromoSettings());

/** Throws unless `tx` sees exactly the rewards of the factory order (one bonus, one cashback). */
async function expectRewardsIn(tx: Tx, orderId: string): Promise<void> {
  const reward = await tx.orderReward.findUnique({ where: { orderId } });
  const bonus = await tx.ledgerEntry.findMany({
    where: { refType: 'REFERRAL', refId: orderId, kind: 'REFERRAL_BONUS' },
  });
  const cashback = await tx.coinEntry.findMany({
    where: { refType: 'ORDER', refId: orderId, kind: 'EARN' },
  });
  const granted =
    reward?.referralTiyin === BONUS_OF_FACTORY_ORDER &&
    bonus.length === 1 &&
    bonus[0]?.amountTiyin === BONUS_OF_FACTORY_ORDER &&
    cashback.length === 1 &&
    cashback[0]?.coins === COINS_OF_FACTORY_ORDER;
  if (!granted) throw new Error(`rewards of ${orderId} are not one bonus and one cashback`);
}

/** The worker's delivery of a PROCESSING order: attempt born SENDING, confirmed, DELIVERED. */
async function workerDelivers(tx: Tx, orderId: string): Promise<void> {
  const attempt = await tx.fulfillmentAttempt.create({
    data: {
      orderId,
      attemptNo: 1,
      adapter: 'FRAGMENT',
      status: 'SENDING',
      request: {},
      externalRef: `roles-${orderId}`,
    },
  });
  await tx.fulfillmentAttempt.update({ where: { id: attempt.id }, data: { status: 'CONFIRMED' } });
  await transitionOrder(tx, { orderId, from: 'PROCESSING', to: 'DELIVERED', actor: 'system' });
}

describe('delivery rewards under the production roles (phase 10 x P11-S6)', () => {
  it('ggpin_fulfillment: the worker delivery grants the bonus and the cashback', async () => {
    const { buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    const error = await asRole('fulfillment', async (tx) => {
      await workerDelivers(tx, order.id);
      await expectRewardsIn(tx, order.id);
    });
    expect(failure(error)).toBe('undefined');
  });

  it("ggpin_fulfillment: the reconciler's resolve to DELIVERED grants them too", async () => {
    const { buyer } = await inviterAndBuyer();
    const { order, transfer } = await reviewOrderOf(buyer);
    const error = await asRole('fulfillment', async (tx) => {
      await resolveNeedsReviewAt(
        tx,
        { orderId: order.id, to: 'DELIVERED', proof: tonTxProof(transfer), resolver: RECONCILER },
        NOW,
      );
      await expectRewardsIn(tx, order.id);
    });
    expect(failure(error)).toBe('undefined');
  });

  it('ggpin_fulfillment cannot write a REFERRAL_BONUS that no delivery decided (row-level security)', async () => {
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    const error = await asRole('fulfillment', (tx) =>
      tx.ledgerEntry.create({
        data: {
          userId: inviter.id,
          kind: 'REFERRAL_BONUS',
          amountTiyin: BONUS_OF_FACTORY_ORDER,
          refType: 'REFERRAL',
          refId: order.id,
        },
      }),
    );
    expect(failure(error)).toContain('row-level security');
  });

  // Security audit L-2: the api's policy is the fulfillment one (its only CoinEntry writer today is
  // the same delivery-rewards.ts), so neither role writes coins that no delivery decided.
  it.each(['fulfillment', 'api'] as const)(
    'ggpin_%s cannot write a cashback EARN (or any other coins) that no delivery decided',
    async (role) => {
      const { buyer } = await inviterAndBuyer();
      const order = await processingOrder(buyer);
      const coins = (kind: 'EARN' | 'SPEND' | 'ADJUSTMENT', amount: bigint, refType: string) =>
        asRole(role, (tx) =>
          tx.coinEntry.create({
            data: { userId: buyer.id, kind, coins: amount, refType, refId: order.id },
          }),
        );
      const rls = 'row-level security';
      expect(failure(await coins('EARN', COINS_OF_FACTORY_ORDER, 'ORDER'))).toContain(rls);
      expect(failure(await coins('SPEND', -COINS_OF_FACTORY_ORDER, 'ORDER'))).toContain(rls);
      expect(failure(await coins('ADJUSTMENT', COINS_OF_FACTORY_ORDER, 'ADMIN_ACTION'))).toContain(
        rls,
      );
    },
  );

  it('ggpin_api cannot give coins to a DELIVERED order whose decision gave none', async () => {
    await setPromoSettings({ cashbackBps: 0 });
    const { buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    await deliverByTransition(order.id);
    expect((await rewardOf(order.id))?.cashbackCoins).toBe(0n);
    const error = await asRole('api', (tx) =>
      tx.coinEntry.create({
        data: {
          userId: buyer.id,
          kind: 'EARN',
          coins: COINS_OF_FACTORY_ORDER,
          refType: 'ORDER',
          refId: order.id,
        },
      }),
    );
    expect(failure(error)).toContain('row-level security');
  });

  it('ggpin_api (owner CLI): order:resolve --delivered grants the rewards', async () => {
    const { buyer } = await inviterAndBuyer();
    const { order, transfer } = await reviewOrderOf(buyer);
    const error = await asRole('api', async (tx) => {
      await resolveNeedsReviewAt(
        tx,
        { orderId: order.id, to: 'DELIVERED', proof: tonTxProof(transfer), resolver: OPERATOR },
        NOW,
      );
      await expectRewardsIn(tx, order.id);
    });
    expect(failure(error)).toBe('undefined');
  });

  it('ggpin_api (owner CLI): order:deliver-after-restore grants the rewards', async () => {
    const { buyer } = await inviterAndBuyer();
    const order = await orderIn(buyer, 'QUEUED');
    await quarantineNow(order.id);
    const error = await asRole('api', async (tx) => {
      await deliverQuarantinedOrder(tx, {
        orderId: order.id,
        evidence: { kind: 'FRAGMENT', ref: `req-roles-${order.id}` },
        operator: QUARANTINE_OPERATOR,
        reason: 'Fragment shows it delivered',
      });
      await expectRewardsIn(tx, order.id);
    });
    expect(failure(error)).toBe('undefined');
  });

  it('ggpin_api creates an order and its PURCHASE debit (the phase 10 order guards read DiscountCode)', async () => {
    const { buyer } = await inviterAndBuyer();
    const quote = await createQuote(buyer.id);
    const error = await asRole('api', async (tx) => {
      const order = await tx.order.create({
        data: {
          userId: buyer.id,
          quoteId: quote.id,
          productId: quote.productId,
          quantity: quote.quantity,
          recipient: { username: 'someone' },
          priceTiyin: quote.priceTiyin,
          costCurrency: quote.costCurrency,
          fxRateId: quote.fxRateId,
          costMinor: quote.costMinor,
          maxCostMinor: quote.maxCostMinor,
          status: 'PAID',
          idempotencyKey: `roles-${quote.id}`,
          requestHash: 'hash-a',
        },
      });
      await tx.ledgerEntry.create({
        data: {
          userId: buyer.id,
          kind: 'PURCHASE',
          amountTiyin: -order.priceTiyin,
          refType: 'ORDER',
          refId: order.id,
        },
      });
    });
    expect(failure(error)).toBe('undefined');
  });
});
