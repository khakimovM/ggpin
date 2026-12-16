import type { PrismaService } from '../../infra/prisma/prisma.service';
import { AttemptsRepository, type NewAttempt } from '../attempts.repository';

// Stage 2 fix round 2 (CR M-5): the SENDING commit takes the payload's advisory locks BEFORE its
// duplicate check, payload hash first, then the Fragment request id (one order: no deadlock).
// A deterministic order check on a fake transaction; the real race is fulfill-duplicate-keys
// "two orders with one payload at the same moment" (e2e). The lock only helps under READ
// COMMITTED (Postgres' default, the worker's): the second transaction's check runs after the
// first one's commit and sees its attempt; under REPEATABLE READ its snapshot would be older.

const HASH = 'a'.repeat(64);
const REQ = 'Synth0ReqId0Of24Chars0Ab';

function fakeRepository(order: string[], spentMicroUsdt = 0n, customerReviews = 0) {
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce(
      (text, part, i) => text + part + (i < values.length ? String(values[i]) : ''),
      '',
    );
  const tx = {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql(strings, ...values);
      if (text.includes('SUM("costMinor")')) {
        order.push(`sum:${String(values[0])}`);
        return Promise.resolve([{ total: spentMicroUsdt.toString() }]);
      }
      if (text.includes('COUNT(DISTINCT')) {
        order.push(`reviews:${values.map(String).join(',')}`);
        return Promise.resolve([{ total: String(customerReviews) }]);
      }
      order.push(`query:${text.includes('"Order"') ? 'lockOrder' : 'other'}`);
      return Promise.resolve([{ status: 'PROCESSING', statusReason: null }]);
    },
    $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql(strings, ...values);
      const key = text.includes('ggpin:payload:')
        ? 'lock:hash'
        : text.includes('ggpin:fragment-ref:')
          ? 'lock:ref'
          : text.includes('ggpin:supplier-spend:')
            ? `lock:spend:${text.split('ggpin:supplier-spend:')[1]?.split(',')[0] ?? ''}`
            : 'lock:req';
      order.push(key);
      return Promise.resolve(1);
    },
    ledgerEntry: {
      findUnique: () => {
        order.push('purchase');
        return Promise.resolve({ amountTiyin: -100n });
      },
    },
    fulfillmentAttempt: {
      findFirst: () => {
        order.push('check:attempt');
        return Promise.resolve(null);
      },
      create: () => {
        order.push('create');
        return Promise.resolve({ id: 'a1' });
      },
    },
    tonTransfer: {
      findFirst: () => {
        order.push('check:transfer');
        return Promise.resolve(null);
      },
    },
  };
  const prisma = {
    client: { $transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) },
  } as unknown as PrismaService;
  return new AttemptsRepository(prisma);
}

const input = (request: NewAttempt['request']): NewAttempt => ({
  orderId: 'cmorder1',
  attemptNo: 1,
  adapter: 'FRAGMENT',
  request,
  externalRef: null,
  costMinor: 1n,
  purchaseTiyin: -100n,
  tonPayloadHash: HASH,
  supplierDailyMaxMicroUsdt: null,
  countsCustomerReviews: false,
});

describe('AttemptsRepository.createSending: lock, then check (CR M-5)', () => {
  it('locks the hash, then the request id, before any duplicate read, then creates', async () => {
    const order: string[] = [];
    await fakeRepository(order).createSending(input({ fragment: { reqId: REQ } }));
    expect(order).toEqual([
      'query:lockOrder',
      'purchase',
      'lock:hash',
      'lock:req',
      'check:attempt',
      'check:transfer',
      'create',
    ]);
  });

  it('with a comment Ref (owner 2026-12-08): hash, request id, then Ref, before any read', async () => {
    const order: string[] = [];
    await fakeRepository(order).createSending(
      input({ fragment: { reqId: REQ, ref: 'FragRef01', refKey: 'fragref01' } }),
    );
    expect(order.filter((step) => step.startsWith('lock:'))).toEqual([
      'lock:hash',
      'lock:req',
      'lock:ref',
    ]);
    expect(order.indexOf('lock:ref')).toBeLessThan(order.indexOf('check:attempt'));
  });

  it('without a request id only the hash is locked', async () => {
    const order: string[] = [];
    await fakeRepository(order).createSending(input({}));
    expect(order.filter((step) => step.startsWith('lock:'))).toEqual(['lock:hash']);
    expect(order.indexOf('lock:hash')).toBeLessThan(order.indexOf('check:attempt'));
  });
});

describe('AttemptsRepository.createSending: the daily limit of a USDT supplier (D-108 (7))', () => {
  const usdt = (costMinor: bigint): NewAttempt => ({
    ...input({}),
    adapter: 'SIM_GAMES',
    costMinor,
    tonPayloadHash: null,
    supplierDailyMaxMicroUsdt: 500n,
  });

  it('the sum is read under the lock of that supplier, right before the attempt is made', async () => {
    const order: string[] = [];
    const result = await fakeRepository(order, 400n).createSending(usdt(100n));
    expect(result.kind).toBe('CREATED');
    expect(order).toEqual([
      'query:lockOrder',
      'purchase',
      'lock:spend:SIM_GAMES',
      'sum:SIM_GAMES',
      'create',
    ]);
  });

  it('one micro-USDT over the limit: no attempt', async () => {
    const order: string[] = [];
    const result = await fakeRepository(order, 400n).createSending(usdt(101n));
    expect(result).toEqual({ kind: 'SUPPLIER_DAILY_LIMIT' });
    expect(order).not.toContain('create');
  });

  it('the reviews of the customer (E-1): counted under the same lock, two are too many', async () => {
    const order: string[] = [];
    const counted = { ...usdt(1n), countsCustomerReviews: true };
    expect(await fakeRepository(order, 0n, 2).createSending(counted)).toEqual({
      kind: 'CUSTOMER_REVIEWS',
    });
    expect(order.slice(2)).toEqual([
      'lock:spend:SIM_GAMES',
      'sum:SIM_GAMES',
      'reviews:SIM_GAMES,cmorder1',
    ]);
    expect((await fakeRepository([], 0n, 1).createSending(counted)).kind).toBe('CREATED');
    // A supplier with an idempotency key: not asked.
    const keyed: string[] = [];
    expect((await fakeRepository(keyed, 0n, 2).createSending(usdt(1n))).kind).toBe('CREATED');
    expect(keyed.some((step) => step.startsWith('reviews:'))).toBe(false);
  });

  it('a TON attempt never takes the supplier lock nor reads the sum', async () => {
    const order: string[] = [];
    await fakeRepository(order, 10_000n).createSending(input({}));
    expect(order.filter((step) => /spend|sum|reviews/.test(step))).toEqual([]);
  });
});
