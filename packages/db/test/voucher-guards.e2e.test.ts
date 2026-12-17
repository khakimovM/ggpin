import { afterAll, describe, expect, it } from 'vitest';
import { openVoucherCode } from '../src/index';
import { expectCheck, expectGuard, expectPrismaCode } from './check-helpers';
import { db, disconnect } from './client';
import { bypassingGuards } from './order-fixtures';
import { VOUCHER_KEYS, cardOrder, deliveredCard, fakeCode, soldVoucher } from './voucher-fixtures';

// Migration voucher_base (D-115): the rules of one gift-card row, on a real PostgreSQL.

afterAll(disconnect);

const NEVER = 'never change';
const ONCE = 'written once';

async function storedCard(code = fakeCode()) {
  const card = await cardOrder();
  const voucher = await db.voucher.create({ data: soldVoucher(card, {}, code) });
  return { ...card, voucher, code };
}

/** A stock row without an order, as the table could hold it before this migration (guards off). */
const oldStockRow = (skuId: string, codeHash: string) =>
  bypassingGuards((tx) =>
    tx.voucher.create({ data: { skuId, codeEnc: 'old-format', codeHash, costMicroUsdt: 1n } }),
  );

describe('a bought code', () => {
  it('is stored sealed and opens only for its own order', async () => {
    const { voucher, order, code } = await storedCard();
    const row = await db.voucher.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(row).toMatchObject({ status: 'SOLD', keyVersion: 1, revealedAt: null });
    expect(JSON.stringify({ ...row, costMicroUsdt: '' })).not.toContain(code);
    expect(
      openVoucherCode(VOUCHER_KEYS.enc, {
        orderId: order.id,
        codeEnc: row.codeEnc,
        keyVersion: row.keyVersion,
      }),
    ).toBe(code);
    const other = await cardOrder();
    expect(() =>
      openVoucherCode(VOUCHER_KEYS.enc, { ...voucher, orderId: other.order.id }),
    ).toThrow('cannot be opened');
  });

  it('is stored once: the same code, order or attempt again is refused', async () => {
    const first = await storedCard();
    const second = await cardOrder();
    const again = soldVoucher(second, {}, first.code);
    expect(again.codeHash).toBe(first.voucher.codeHash);
    await expectPrismaCode(db.voucher.create({ data: again }), 'P2002');
    await expectPrismaCode(db.voucher.create({ data: soldVoucher(first) }), 'P2002');
    // One purchase, one code: the unique index on its own, with the guards off.
    await expectPrismaCode(
      bypassingGuards((tx) =>
        tx.voucher.create({ data: soldVoucher(second, { attemptId: first.attempt.id }) }),
      ),
      'P2002',
    );
    await db.voucher.create({ data: soldVoucher(second) });
  });

  it('never changes: the code, its hash, key version, pack, cost and birth', async () => {
    const { voucher } = await storedCard();
    const other = await cardOrder();
    const changes = [
      { codeEnc: soldVoucher(other).codeEnc },
      { codeHash: 'a'.repeat(64) },
      { codeLast4: 'ZZZZ' },
      { codeLast4: null },
      { keyVersion: 2 },
      { keyVersion: null },
      { skuId: other.skuId },
      { costMicroUsdt: 1n },
      { createdAt: new Date(0) },
      { id: 'another-id' },
    ];
    for (const data of changes) {
      await expectGuard(db.voucher.update({ where: { id: voucher.id }, data }), NEVER);
    }
    expect(await db.voucher.findUniqueOrThrow({ where: { id: voucher.id } })).toEqual(voucher);
  });

  it('never moves to another order or attempt, and is never unlinked', async () => {
    const { voucher, order } = await storedCard();
    const other = await cardOrder();
    const secondAttempt = await bypassingGuards((tx) =>
      tx.fulfillmentAttempt.create({
        data: {
          orderId: order.id,
          attemptNo: 2,
          adapter: 'BUYPIN',
          status: 'FAILED',
          request: {},
        },
      }),
    );
    for (const data of [
      { orderId: other.order.id },
      { orderId: null },
      { attemptId: secondAttempt.id },
      { attemptId: null },
    ]) {
      await expectGuard(db.voucher.update({ where: { id: voucher.id }, data }), ONCE);
    }
  });

  it('is never deleted', async () => {
    const { voucher } = await storedCard();
    await expectGuard(db.voucher.delete({ where: { id: voucher.id } }), 'never deleted');
  });

  it('is revealed only when its order is DELIVERED, by the clock of the database', async () => {
    const sent = new Date('2020-01-01T00:00:00.000Z');
    const waiting = await storedCard();
    await expectGuard(
      db.voucher.update({ where: { id: waiting.voucher.id }, data: { revealedAt: sent } }),
      'of a DELIVERED order',
    );
    const { voucher } = await deliveredCard();
    const row = await db.voucher.update({
      where: { id: voucher.id },
      data: { revealedAt: sent },
    });
    const [clock] = await db.$queryRaw<{ age: number }[]>`
      SELECT EXTRACT(EPOCH FROM (now() AT TIME ZONE 'UTC') - "revealedAt")::float8 AS age
      FROM "Voucher" WHERE "id" = ${voucher.id}`;
    expect(row.revealedAt).not.toEqual(sent);
    expect(Math.abs(clock?.age ?? Infinity)).toBeLessThan(30);
  });

  it('is revealed once: the first time stays', async () => {
    const { voucher } = await deliveredCard();
    const where = { id: voucher.id };
    const { revealedAt } = await db.voucher.update({ where, data: { revealedAt: new Date() } });
    expect(revealedAt).not.toBeNull();
    await expectGuard(db.voucher.update({ where, data: { revealedAt: new Date(0) } }), ONCE);
    await expectGuard(db.voucher.update({ where, data: { revealedAt: null } }), ONCE);
    // The same value again, and the later INVALID mark, keep it.
    await db.voucher.update({ where, data: { revealedAt } });
    await db.voucher.update({ where, data: { status: 'INVALID' } });
    expect((await db.voucher.findUniqueOrThrow({ where })).revealedAt).toEqual(revealedAt);
  });

  it('goes from SOLD only to INVALID, and INVALID is final', async () => {
    const { voucher } = await deliveredCard();
    const where = { id: voucher.id };
    for (const status of ['AVAILABLE', 'RESERVED'] as const) {
      await expectGuard(db.voucher.update({ where, data: { status } }), 'is not allowed');
    }
    await db.voucher.update({ where, data: { status: 'INVALID' } });
    for (const status of ['AVAILABLE', 'RESERVED', 'SOLD'] as const) {
      await expectGuard(db.voucher.update({ where, data: { status } }), 'is not allowed');
    }
    await expectGuard(
      db.voucher.update({ where, data: { revealedAt: new Date() } }),
      'on a SOLD row',
    );
  });
});

describe('a row that may not be born', () => {
  it('without its order or a sealed code, whatever its status', async () => {
    const card = await cardOrder();
    const plain = { codeEnc: 'FAKE-CARD-PLAIN-CODE', codeHash: 'FAKE-HASH', keyVersion: null };
    for (const status of ['AVAILABLE', 'RESERVED', 'SOLD', 'INVALID'] as const) {
      for (const overrides of [
        { ...plain },
        { ...plain, orderId: null, attemptId: null },
        { orderId: null, attemptId: null },
      ]) {
        await expectGuard(
          db.voucher.create({ data: soldVoucher(card, { ...overrides, status }) }),
          'for its order, with a sealed code',
        );
      }
    }
    expect(await db.voucher.count({ where: { skuId: card.skuId } })).toBe(0);
  });

  it('SOLD without its attempt, or already revealed, or AVAILABLE with an order', async () => {
    const card = await cardOrder();
    const create = (overrides: Parameters<typeof soldVoucher>[1]) =>
      db.voucher.create({ data: soldVoucher(card, overrides) });
    await expectGuard(create({ attemptId: null }), 'only with its attempt');
    await expectGuard(create({ revealedAt: new Date() }), 'unrevealed');
    await expectGuard(create({ status: 'AVAILABLE' }), 'is not AVAILABLE');
  });

  it('of another pack than the order bought, or with an attempt of another order', async () => {
    const card = await cardOrder();
    const other = await cardOrder();
    await expectGuard(
      db.voucher.create({ data: soldVoucher(card, { skuId: other.skuId }) }),
      'its own pack',
    );
    await expectGuard(
      db.voucher.create({ data: soldVoucher(card, { attemptId: other.attempt.id }) }),
      'attempt of its own order',
    );
  });

  it('with a key version but a plain code, a plain hash or a wrong last four', async () => {
    const card = await cardOrder();
    const bad: Parameters<typeof soldVoucher>[1][] = [
      { codeEnc: 'FAKE-CARD-PLAIN-CODE' },
      { codeEnc: `${'A'.repeat(60)} plain` },
      { codeHash: 'not-a-hash' },
      { keyVersion: 0 },
      { keyVersion: 10_000 },
    ];
    for (const overrides of bad) {
      await expectCheck(
        db.voucher.create({ data: soldVoucher(card, overrides) }),
        'Voucher_sealed_check',
      );
    }
    await expectCheck(
      db.voucher.create({ data: soldVoucher(card, { codeLast4: 'AB-1' }) }),
      'Voucher_code_last4_check',
    );
  });
});

describe('a stock row of the old shape', () => {
  it('that exists already can be updated; it can not be sold with an unsealed code', async () => {
    const card = await cardOrder();
    const row = await oldStockRow(card.skuId, 'old-hash');
    const where = { id: row.id };
    await db.voucher.update({ where, data: { status: 'RESERVED', orderId: card.order.id } });
    await expectGuard(db.voucher.update({ where, data: { status: 'SOLD' } }), 'a sealed code');
    await expectGuard(db.voucher.update({ where, data: { status: 'AVAILABLE' } }), 'AVAILABLE');
    const free = await oldStockRow(card.skuId, 'old-hash-2');
    await db.voucher.update({ where: { id: free.id }, data: { status: 'INVALID' } });
    const second = await addAttemptOf();
    await expectGuard(
      db.voucher.update({ where, data: { attemptId: second } }),
      'attempt of its own order',
    );
  });
});

async function addAttemptOf(): Promise<string> {
  const { attempt } = await cardOrder();
  return attempt.id;
}
