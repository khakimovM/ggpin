import type { Client } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { db } from './client';
import { createUser } from './factories';
import { createBankMessage, createCard, p2pIntentData } from './payments-factories';
import { TEST_MS, connect } from './race-utils';

// Migration p11_ledger_links, Payment_card_cap_check, security audit C2-1 / C2-1r (P11-S6 rounds
// 6-7): the cap sums the card's CONFIRMED credits after taking the card lock, which sees the other
// credits only under READ COMMITTED (a new snapshot per statement). REPEATABLE READ and SERIALIZABLE
// keep an older snapshot (SSI catches the overlap only when both credits are SERIALIZABLE), so an
// automatic credit committed in either is refused (GG006) whatever the sum. A review credit is not
// checked at all.

const ISOLATION_RULE = 'outside READ COMMITTED;';
const LIMIT = 2_000_000n;

let seq = 0;
async function payable(card: { id: string; last4: string }, baseTiyin: bigint) {
  seq = (seq % 998) + 1;
  const amountTiyin = baseTiyin + BigInt(seq) * 100n;
  const user = await createUser();
  const intent = await db.paymentIntent.create({
    data: p2pIntentData(user.id, card.id, { baseAmountTiyin: baseTiyin, amountTiyin }),
  });
  const message = await createBankMessage({ cardId: card.id, last4: card.last4, amountTiyin });
  return { userId: user.id, intentId: intent.id, messageId: message.id, amountTiyin };
}

type Payable = Awaited<ReturnType<typeof payable>>;
const insertSql = (p: Payable, id: string) =>
  `INSERT INTO "Payment"(id,"intentId","userId",provider,"providerTxnId","amountTiyin",status,raw,"bankMessageId","confirmedAt","updatedAt")
   VALUES ('${id}','${p.intentId}','${p.userId}','P2P_CARD','iso:${id}',${String(p.amountTiyin)},'CONFIRMED','{}','${p.messageId}',now(),now())`;

const clients: Client[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.end()));
});

async function client(): Promise<Client> {
  const c = await connect();
  clients.push(c);
  return c;
}

/** One automatic credit in its own transaction at `level`; the COMMIT's error, or null. */
async function creditAt(level: string, p: Payable, id: string): Promise<unknown> {
  const c = await client();
  await c.query(`BEGIN ISOLATION LEVEL ${level}`);
  await c.query(insertSql(p, id));
  try {
    await c.query('COMMIT');
    return null;
  } catch (error) {
    return error;
  }
}

describe('the card cap refuses a credit outside READ COMMITTED (C2-1, C2-1r)', () => {
  it('REPEATABLE READ: one credit well within the limit is refused at COMMIT (GG006)', async () => {
    const card = await createCard({ status: 'ACTIVE', receiveLimitTiyin: LIMIT });
    const p = await payable(card, 500_000n);
    const error = await creditAt('REPEATABLE READ', p, `iso_rr_${card.id}`);
    expect(error).toMatchObject({ code: 'GG006' });
    expect(String(error)).toContain(ISOLATION_RULE);
    expect(await db.payment.count({ where: { intentId: p.intentId } })).toBe(0);
  });

  it(
    'two parallel REPEATABLE READ credits that only fit one at a time: neither commits',
    async () => {
      const card = await createCard({ status: 'ACTIVE', receiveLimitTiyin: LIMIT });
      const a = await payable(card, 1_200_000n);
      const b = await payable(card, 1_200_000n);
      const [ca, cb] = [await client(), await client()];
      for (const [c, p, id] of [
        [ca, a, `iso_a_${card.id}`],
        [cb, b, `iso_b_${card.id}`],
      ] as const) {
        await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        // The snapshot is taken here, before either credit exists: the attack's starting point.
        await c.query('SELECT 1 FROM "Payment" LIMIT 1');
        await c.query(insertSql(p, id));
      }
      const results = await Promise.allSettled([ca.query('COMMIT'), cb.query('COMMIT')]);
      for (const r of results) {
        expect(r.status).toBe('rejected');
        expect(String((r as PromiseRejectedResult).reason)).toContain(ISOLATION_RULE);
      }
      const ids = [a.intentId, b.intentId];
      expect(await db.payment.count({ where: { intentId: { in: ids } } })).toBe(0);
    },
    TEST_MS,
  );

  it('SERIALIZABLE: one credit well within the limit is refused at COMMIT (GG006, C2-1r)', async () => {
    const card = await createCard({ status: 'ACTIVE', receiveLimitTiyin: LIMIT });
    const p = await payable(card, 500_000n);
    const error = await creditAt('SERIALIZABLE', p, `iso_ser_${card.id}`);
    expect(error).toMatchObject({ code: 'GG006' });
    expect(String(error)).toContain(ISOLATION_RULE);
    expect(await db.payment.count({ where: { intentId: p.intentId } })).toBe(0);
  });

  it('READ COMMITTED credits within the limit commit', async () => {
    const card = await createCard({ status: 'ACTIVE', receiveLimitTiyin: LIMIT });
    const first = await payable(card, 500_000n);
    const second = await payable(card, 500_000n);
    expect(await creditAt('READ COMMITTED', first, `iso_rc1_${card.id}`)).toBeNull();
    expect(await creditAt('READ COMMITTED', second, `iso_rc2_${card.id}`)).toBeNull();
    const ids = [first.intentId, second.intentId];
    expect(await db.payment.count({ where: { intentId: { in: ids } } })).toBe(2);
  });
});
