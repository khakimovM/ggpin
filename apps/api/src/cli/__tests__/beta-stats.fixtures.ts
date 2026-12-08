import { randomBytes, randomInt } from 'node:crypto';
import {
  appendLedgerEntry,
  resolveNeedsReview,
  type OrderStatus,
  type PrismaClient,
} from '@repo/db';
import {
  fixtureCatalog,
  fixtureQuote,
  moveOrder,
  paidOrder,
} from '../../modules/admin/__tests__/admin-fixture-orders';
import { buildOrdersCatalog } from '../../modules/orders/__tests__/orders-e2e.fixtures';
import type { OpsE2e } from './ops-e2e.harness';
import { reviewOrder, tonTxProof } from './order-cli.fixtures';

// The rows of the stats:beta e2e, built only along the legal paths the database allows (the
// admin fixtures' persistent `bs-` catalog: cost 1 USDT at 12 500 = 12 500 so'm per order).
// SYNTHETIC: generated PAN, sender ids 931…, made-up names.

const MINUTE = 60_000;
const hex = (n: number): string => randomBytes(n).toString('hex');
const RECIPIENT = { username: 'beta_someone', displayName: 'Beta One' };
export const PRICE = 1_600_000n; // profit 350 000 tiyin
export const LOSS_PRICE = 1_000_000n; // profit -250 000 tiyin
export const TOPUP_TIYIN = 5_012_300n;

type Db = PrismaClient;

async function order(db: Db, userId: string, priceTiyin: bigint): Promise<string> {
  const catalog = await fixtureCatalog(db, 'bs-');
  const quote = await fixtureQuote(db, catalog, userId, { priceTiyin, recipient: RECIPIENT });
  return (await paidOrder(db, quote, 'bs-')).id;
}

/**
 * A NEEDS_REVIEW order (CONFIRM_TIMEOUT, its TON transfer CONFIRMED on the chain) resolved to
 * DELIVERED by the reconciler with the chain proof, through the only exit there is.
 */
async function reviewedThenDelivered(db: Db, userId: string): Promise<string> {
  const catalog = await buildOrdersCatalog(db, `bs${hex(4)}`);
  const { orderId, transfer } = await reviewOrder(db, catalog, userId, 'CONFIRMED', {
    priceTiyin: PRICE,
  });
  if (transfer === null) throw new Error('fixture: no transfer');
  await db.$transaction((tx) =>
    resolveNeedsReview(tx, {
      orderId,
      to: 'DELIVERED',
      proof: { ...tonTxProof(transfer), reason: 'reconciler: transfer confirmed on chain' },
      resolver: { kind: 'reconciler' },
    }),
  );
  return orderId;
}

/**
 * Seven orders of two new users: three DELIVERED (one at a loss, one through NEEDS_REVIEW), one
 * FAILED + REFUNDED, one HELD, one still PROCESSING, one CANCELLED.
 */
export async function buildOrders(t: OpsE2e) {
  const db = t.db();
  const [a, b] = [await t.user(), await t.user()];
  const ids: string[] = [];
  const plan: readonly (readonly [string, bigint, OrderStatus | 'REVIEWED'])[] = [
    [a, PRICE, 'DELIVERED'],
    [a, LOSS_PRICE, 'DELIVERED'],
    [b, PRICE, 'REVIEWED'],
    [b, PRICE, 'REFUNDED'],
    [a, PRICE, 'HELD'],
    [b, PRICE, 'PROCESSING'],
    [a, PRICE, 'CANCELLED'],
  ];
  for (const [userId, price, to] of plan) {
    if (to === 'REVIEWED') {
      ids.push(await reviewedThenDelivered(db, userId));
      continue;
    }
    const id = await order(db, userId, price);
    await moveOrder(db, id, to);
    ids.push(id);
  }
  return { userIds: [a, b], orderIds: ids };
}

/**
 * Top-ups of a third user: one PAID intent with its CONFIRMED payment and TOPUP entry (one
 * transaction, as the matcher writes them), one EXPIRED, one CANCELLED, and an OPEN review.
 */
export async function buildTopups(t: OpsE2e) {
  const db = t.db();
  const userId = await t.user();
  const card = await t.card();
  const tgDate = new Date(Date.now() - MINUTE);
  const message = await db.bankMessage.create({
    data: {
      source: 'HUMO_BOT',
      senderId: 931_000_000_000n + BigInt(randomInt(1_000_000)),
      tgMessageId: BigInt(`0x${hex(6)}`),
      tgDate,
      textSha256: hex(32),
      parserVersion: 1,
      parseStatus: 'PARSED',
      direction: 'CREDIT',
      amountTiyin: TOPUP_TIYIN,
      balanceAfterTiyin: 777_000_000n,
      last4: card.last4,
      bankTxnAt: tgDate,
      cardId: card.id,
      channel: 'P2P',
      rawText: {
        create: {
          text: 'synthetic credit',
          purgeAfter: new Date(Date.now() + 30 * 24 * 60 * MINUTE),
        },
      },
    },
  });
  const createdAt = new Date(tgDate.getTime() - 5 * MINUTE);
  const expiresAt = new Date(createdAt.getTime() + 30 * MINUTE);
  const paid = await db.$transaction(async (tx) => {
    const intent = await tx.paymentIntent.create({
      data: {
        userId,
        provider: 'P2P_CARD',
        cardId: card.id,
        amountTiyin: TOPUP_TIYIN,
        baseAmountTiyin: 5_000_000n,
        status: 'PAID',
        purpose: 'TOPUP',
        idempotencyKey: `bs-${hex(8)}`,
        requestHash: 'h',
        createdAt,
        expiresAt,
        paidAt: tgDate,
        reservedUntil: new Date(expiresAt.getTime() + 24 * 60 * MINUTE),
      },
    });
    const payment = await tx.payment.create({
      data: {
        intentId: intent.id,
        userId,
        provider: 'P2P_CARD',
        providerTxnId: `${message.senderId.toString()}:${message.tgMessageId.toString()}`,
        amountTiyin: TOPUP_TIYIN,
        status: 'CONFIRMED',
        bankMessageId: message.id,
        confirmedAt: tgDate,
        raw: {},
      },
    });
    await appendLedgerEntry(tx, {
      userId,
      kind: 'TOPUP',
      amountTiyin: TOPUP_TIYIN,
      refType: 'PAYMENT',
      refId: payment.id,
    });
    return { intentId: intent.id, paymentId: payment.id };
  });
  const now = new Date();
  const expired = await t.intent(userId, {
    cardId: card.id,
    amountTiyin: 3_004_500n,
    status: 'EXPIRED',
    createdAt: now,
  });
  const cancelled = await t.intent(userId, {
    cardId: card.id,
    amountTiyin: 2_007_800n,
    status: 'CANCELLED',
    createdAt: now,
  });
  const other = await t.message({ card, amountTiyin: 4_000_100n });
  const reviewId = await t.review(other.id, 'NO_MATCH', { cardId: card.id });
  return {
    userId,
    pan: card.pan,
    ids: [
      card.id,
      message.id,
      other.id,
      paid.intentId,
      paid.paymentId,
      expired,
      cancelled,
      reviewId,
    ],
  };
}
