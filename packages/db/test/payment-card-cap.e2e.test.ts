import type { Client } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { expectGuard } from './check-helpers';
import { db } from './client';
import { createUser } from './factories';
import {
  createBankMessage,
  createCard,
  createReview,
  p2pIntentData,
  paymentData,
} from './payments-factories';
import { TEST_MS, connect, pidOf, waitUntilBlocked } from './race-utils';

// Migration p11_ledger_links, Payment_card_cap_check (owner 2026-11-29, security audit M-1 (2)):
// an AUTOMATIC credit (CONFIRMED P2P_CARD payment without a review) never takes its card past
// receiveLimitTiyin; the sum counts every CONFIRMED P2P_CARD payment of the card, review credits
// included, and a review credit itself is never refused. Checked at COMMIT (GG006).

const CAP_RULE = 'past its receive limit';
const LIMIT = 2_000_000n;

let suffix = 0;
/** Base 5 000 so'm + a suffix unique per call: one card never holds one amount twice (EXCLUDE). */
function amountOf(baseTiyin: bigint): bigint {
  suffix = (suffix % 998) + 1;
  return baseTiyin + BigInt(suffix) * 100n;
}

async function activeCard(limit = LIMIT) {
  return createCard({ status: 'ACTIVE', receiveLimitTiyin: limit });
}

/** A PENDING intent of a new user on `card` and the parsed CREDIT that pays it. */
async function payable(card: { id: string; last4: string }, baseTiyin: bigint) {
  const user = await createUser();
  const amountTiyin = amountOf(baseTiyin);
  const intent = await db.paymentIntent.create({
    data: p2pIntentData(user.id, card.id, { baseAmountTiyin: baseTiyin, amountTiyin }),
  });
  const message = await createBankMessage({ cardId: card.id, last4: card.last4, amountTiyin });
  return { userId: user.id, intentId: intent.id, messageId: message.id, amountTiyin };
}

function autoCredit(p: Awaited<ReturnType<typeof payable>>) {
  return db.payment.create({
    data: paymentData(p.userId, p.messageId, { intentId: p.intentId, amountTiyin: p.amountTiyin }),
  });
}

async function reviewCredit(card: { id: string; last4: string }, amountTiyin: bigint) {
  const user = await createUser();
  const message = await createBankMessage({ cardId: card.id, last4: card.last4, amountTiyin });
  const review = await createReview({ bankMessageId: message.id, cardId: card.id });
  return db.payment.create({
    data: paymentData(user.id, message.id, { amountTiyin, reviewId: review.id }),
  });
}

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.end()));
});

describe('automatic credits stay within the card limit (Payment_card_cap_check)', () => {
  it('a credit that brings the card exactly to its limit commits', async () => {
    const card = await activeCard(LIMIT);
    const auto = await payable(card, 1_000_000n);
    await reviewCredit(card, LIMIT - auto.amountTiyin);
    await autoCredit(auto);
    expect(await db.payment.count({ where: { intentId: auto.intentId } })).toBe(1);
  });

  it('a credit past the limit is refused at COMMIT (GG006)', async () => {
    const card = await activeCard(LIMIT);
    await autoCredit(await payable(card, 1_500_000n));
    const over = await payable(card, 500_000n);
    await expectGuard(autoCredit(over), CAP_RULE, 'GG006');
    expect(await db.payment.count({ where: { intentId: over.intentId } })).toBe(0);
  });

  it('review credits count toward the limit of a later automatic credit', async () => {
    const card = await activeCard(LIMIT);
    await reviewCredit(card, 1_800_000n);
    await expectGuard(autoCredit(await payable(card, 500_000n)), CAP_RULE, 'GG006');
  });

  it('a review credit is never refused, even far past the limit (the owner decides)', async () => {
    const card = await activeCard(LIMIT);
    await reviewCredit(card, 1_900_000n);
    const big = await reviewCredit(card, 5_000_000n);
    expect(big.status).toBe('CONFIRMED');
  });

  it('a reversed (CANCELLED) payment no longer counts', async () => {
    const card = await activeCard(LIMIT);
    const first = await autoCredit(await payable(card, 1_500_000n));
    await db.payment.update({
      where: { id: first.id },
      data: { status: 'CANCELLED', cancelledAt: new Date() },
    });
    await autoCredit(await payable(card, 1_500_000n));
  });

  it('only the card of the payment counts: another card full does not matter', async () => {
    const full = await activeCard(LIMIT);
    await reviewCredit(full, 5_000_000n);
    const other = await activeCard(LIMIT);
    await autoCredit(await payable(other, 1_500_000n));
  });

  it(
    'the check takes the card lock: two automatic credits that only fit one at a time are counted in turn',
    async () => {
      const card = await activeCard(LIMIT);
      const a = await payable(card, 1_200_000n);
      const b = await payable(card, 1_200_000n);
      const [holder, ca, cb] = [await connect(), await connect(), await connect()];
      clients.push(holder, ca, cb);
      // The matcher's card lock, held elsewhere: both COMMITs must wait for it.
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`topup-card:${card.id}`]);
      const insert = (p: typeof a, id: string) =>
        `INSERT INTO "Payment"(id,"intentId","userId",provider,"providerTxnId","amountTiyin",status,raw,"bankMessageId","confirmedAt","updatedAt")
         VALUES ('${id}','${p.intentId}','${p.userId}','P2P_CARD','cap:${id}',${String(p.amountTiyin)},'CONFIRMED','{}','${p.messageId}',now(),now())`;
      for (const [client, p, id] of [
        [ca, a, `cap_a_${card.id}`],
        [cb, b, `cap_b_${card.id}`],
      ] as const) {
        await client.query('BEGIN');
        await client.query(insert(p, id));
      }
      // The pids first: a pg Client queues every query behind a COMMIT that waits.
      const [pidA, pidB] = [await pidOf(ca), await pidOf(cb)];
      const commitA = ca.query('COMMIT');
      await waitUntilBlocked(pidA);
      const commitB = cb.query('COMMIT');
      await waitUntilBlocked(pidB);
      await holder.query('COMMIT');
      const results = await Promise.allSettled([commitA, commitB]);
      const refused = results.filter((r) => r.status === 'rejected');
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(refused).toHaveLength(1);
      expect(String((refused[0] as PromiseRejectedResult).reason)).toContain(CAP_RULE);
      expect(
        await db.payment.count({ where: { intentId: { in: [a.intentId, b.intentId] } } }),
      ).toBe(1);
    },
    TEST_MS,
  );
});
