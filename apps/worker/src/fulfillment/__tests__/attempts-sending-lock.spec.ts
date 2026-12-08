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

function fakeRepository(order: string[]) {
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce(
      (text, part, i) => text + part + (i < values.length ? String(values[i]) : ''),
      '',
    );
  const tx = {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      order.push(`query:${sql(strings, ...values).includes('"Order"') ? 'lockOrder' : 'other'}`);
      return Promise.resolve([{ status: 'PROCESSING', statusReason: null }]);
    },
    $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql(strings, ...values);
      const key = text.includes('ggpin:payload:')
        ? 'lock:hash'
        : text.includes('ggpin:fragment-ref:')
          ? 'lock:ref'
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
