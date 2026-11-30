import { describe, expect, it } from 'vitest';
import type { TonTransferStatus } from '../src/index';
import { expectPrismaCode } from './check-helpers';
import { db } from './client';
import { addAttempt, addTransfer, moveAttempt, moveTransfer, paidOrder } from './order-fixtures';

// Migration 13 (phase 5 S8 round 2, security audit M-2): one live ORDER transfer per payload.
// The worker refuses a duplicate in its SENDING commit; this index is the fence behind that check
// for two orders that race past it. EXPIRED and ONCHAIN_FAILED provably paid nothing and do not
// count, so the same order's next attempt (or a later order) may sign the payload again.

const INDEX = 'TonTransfer_order_payloadHash_active_key';
const PAYLOAD = 'f'.repeat(64);

/** A PROCESSING order with an attempt whose transfer carries PAYLOAD, in `status`. */
async function orderPaying(status: TonTransferStatus) {
  const { order } = await paidOrder('PROCESSING');
  const attempt = await addAttempt(order.id, 'SENDING');
  const transfer = await addTransfer(attempt.id, status, { payloadHash: PAYLOAD });
  return { order, attempt, transfer };
}

async function secondOrderAttempt() {
  const { order } = await paidOrder('PROCESSING');
  return addAttempt(order.id, 'SENDING');
}

describe('one live ORDER transfer per payload (migration 13, SA M-2)', () => {
  it('the index exists, unique and partial on ORDER minus EXPIRED / ONCHAIN_FAILED', async () => {
    const rows = await db.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE tablename = 'TonTransfer' AND indexname = ${INDEX}`;
    expect(rows).toHaveLength(1);
    const def = rows[0]?.indexdef ?? '';
    expect(def).toContain('CREATE UNIQUE INDEX');
    expect(def).toContain('("payloadHash")');
    expect(def).toContain("purpose = 'ORDER'");
    expect(def).toMatch(/EXPIRED.*ONCHAIN_FAILED/);
  });

  it.each<TonTransferStatus>(['SIGNED', 'BROADCAST', 'CONFIRMED', 'BOUNCED', 'CONSUMED_UNMATCHED'])(
    'a live %s transfer of one order: a second order inserting the same payload is refused',
    async (status) => {
      await orderPaying(status);
      const attempt = await secondOrderAttempt();
      await expectPrismaCode(addTransfer(attempt.id, 'SIGNED', { payloadHash: PAYLOAD }), 'P2002');
    },
  );

  it('the refusal names this index (a plain INSERT, no Prisma model logic in between)', async () => {
    const first = await orderPaying('SIGNED');
    const attempt = await secondOrderAttempt();
    const error: unknown = await db.$executeRaw`
      INSERT INTO "TonTransfer" ("id", "purpose", "attemptId", "network", "walletAddress", "seqno",
        "validUntil", "toAddress", "amountNanoTon", "payloadHash", "extMsgHash", "bocBase64",
        "status", "updatedAt")
      VALUES ('dup-payload-transfer', 'ORDER', ${attempt.id}, 'mainnet', ${'0:' + 'b'.repeat(64)},
        41, ${first.transfer.validUntil}, ${'0:' + 'c'.repeat(64)}, 235000000, ${PAYLOAD},
        ${'e'.repeat(64)}, 'te6cc', 'SIGNED', now())`.then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(error)).toContain(INDEX);
  });

  it.each<TonTransferStatus>(['EXPIRED', 'ONCHAIN_FAILED'])(
    'a %s transfer paid nothing: another order may sign the same payload',
    async (status) => {
      await orderPaying(status);
      const attempt = await secondOrderAttempt();
      await expect(
        addTransfer(attempt.id, 'SIGNED', { payloadHash: PAYLOAD }),
      ).resolves.toMatchObject({ payloadHash: PAYLOAD, status: 'SIGNED' });
    },
  );

  it("the same order's next attempt after EXPIRED signs the same payload again", async () => {
    const { order, attempt, transfer } = await orderPaying('SIGNED');
    await moveTransfer(transfer.id, 'EXPIRED');
    await moveAttempt(attempt.id, 'FAILED');
    const next = await addAttempt(order.id, 'SENDING', { attemptNo: 2 });
    await expect(addTransfer(next.id, 'SIGNED', { payloadHash: PAYLOAD })).resolves.toMatchObject({
      payloadHash: PAYLOAD,
    });
  });

  it('the self-test may repeat its payload (SELFTEST is outside the index)', async () => {
    const selftest = (n: number) =>
      db.tonTransfer.create({
        data: {
          purpose: 'SELFTEST',
          network: 'testnet',
          walletAddress: `0:${n.toString(16).padStart(64, 'a')}`,
          seqno: n,
          validUntil: new Date('2026-11-11T10:01:00.000Z'),
          toAddress: '0:' + 'c'.repeat(64),
          amountNanoTon: 1n,
          payloadHash: PAYLOAD,
          extMsgHash: n.toString(16).padStart(64, 'b'),
          bocBase64: 'te6cc',
          status: 'SIGNED',
        },
      });
    await selftest(1);
    await expect(selftest(2)).resolves.toMatchObject({ payloadHash: PAYLOAD });
  });
});
