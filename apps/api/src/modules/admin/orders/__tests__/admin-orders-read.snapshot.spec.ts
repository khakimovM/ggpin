import type { PrismaService } from '../../../../infra/prisma/prisma.service';
import { AdminOrdersReadRepository } from '../admin-orders-read.repository';

// CR #2: the order page reads ONE snapshot. Every read of `detailSnapshot` must run on the
// transaction client of a read-only REPEATABLE READ transaction, the first statement being
// `SET TRANSACTION READ ONLY`. The fake client throws when a read reaches the outer client (or the
// transaction client after the transaction has ended), so a helper handed `this.db` instead of
// `tx` fails here.

type Call = { readonly on: 'tx'; readonly what: string };

const ORDER = { id: 'cm00000000000000000order1' };
const NOTE = { id: 'a1', actorId: 'admin-1', after: { text: 'n' }, createdAt: new Date(0) };

function fakePrisma(detail: object | null) {
  const calls: Call[] = [];
  const state = { open: false };
  const txOptions: unknown[] = [];
  const record = (what: string) => {
    if (!state.open) throw new Error(`${what}: called outside the snapshot transaction`);
    calls.push({ on: 'tx', what });
  };
  const sql = (strings: TemplateStringsArray) => strings.join('?').replace(/\s+/g, ' ').trim();
  const tx = {
    $executeRaw: (strings: TemplateStringsArray) => {
      record(`exec ${sql(strings)}`);
      return Promise.resolve(0);
    },
    $queryRaw: (strings: TemplateStringsArray) => {
      record(`query ${sql(strings).slice(0, 40)}`);
      return Promise.resolve([{ total: '300000' }]);
    },
    order: {
      findUnique: () => {
        record('order.findUnique');
        return Promise.resolve(detail);
      },
    },
    auditLog: {
      findMany: (args: { where: { action?: string } }) => {
        record(`auditLog.findMany ${args.where.action ?? 'all'}`);
        return Promise.resolve(args.where.action === 'ORDER_NOTE' ? [NOTE] : [{ id: 'a1' }]);
      },
    },
    ledgerEntry: {
      findMany: () => {
        record('ledgerEntry.findMany');
        return Promise.resolve([]);
      },
    },
    adminUser: {
      findMany: () => {
        record('adminUser.findMany');
        return Promise.resolve([{ id: 'admin-1', name: 'Ali' }]);
      },
    },
  };
  const outside = (name: string) => () => {
    throw new Error(`${name}: read on the outer client, not the snapshot transaction`);
  };
  const client = new Proxy(
    {
      $transaction: async (fn: (t: typeof tx) => Promise<unknown>, options: unknown) => {
        txOptions.push(options);
        state.open = true;
        try {
          return await fn(tx);
        } finally {
          state.open = false;
        }
      },
    },
    {
      get(target, prop: string) {
        if (prop === '$transaction') return target.$transaction;
        if (prop.startsWith('$')) return outside(prop);
        return new Proxy({}, { get: (_t, method: string) => outside(`${prop}.${method}`) });
      },
    },
  );
  const prisma = { client } as unknown as PrismaService;
  return { prisma, calls, txOptions };
}

describe('AdminOrdersReadRepository.detailSnapshot (one read-only snapshot, CR #2)', () => {
  it('runs every read on tx inside a REPEATABLE READ transaction opened READ ONLY', async () => {
    const fake = fakePrisma(ORDER);
    const snapshot = await new AdminOrdersReadRepository(fake.prisma).detailSnapshot(ORDER.id);

    expect(fake.txOptions).toEqual([{ isolationLevel: 'RepeatableRead' }]);
    expect(fake.calls[0]).toEqual({ on: 'tx', what: 'exec SET TRANSACTION READ ONLY' });
    const what = fake.calls.map((c) => c.what);
    // ledgerOf, refundedOf and notesOf each reached the transaction client.
    expect(what).toEqual([
      'exec SET TRANSACTION READ ONLY',
      'order.findUnique',
      'auditLog.findMany all',
      'ledgerEntry.findMany',
      expect.stringMatching(/^query SELECT COALESCE\(SUM/),
      'auditLog.findMany ORDER_NOTE',
      'adminUser.findMany',
    ]);
    expect(snapshot).toEqual({
      detail: ORDER,
      ledger: [],
      refundedTiyin: 300_000n,
      notes: { rows: [NOTE], authors: new Map([['admin-1', 'Ali']]) },
    });
  });

  it('an unknown order: null, read inside the same snapshot, nothing else read', async () => {
    const fake = fakePrisma(null);
    await expect(
      new AdminOrdersReadRepository(fake.prisma).detailSnapshot('missing'),
    ).resolves.toBeNull();
    expect(fake.txOptions).toEqual([{ isolationLevel: 'RepeatableRead' }]);
    expect(fake.calls.map((c) => c.what)).toEqual([
      'exec SET TRANSACTION READ ONLY',
      'order.findUnique',
    ]);
  });
});
