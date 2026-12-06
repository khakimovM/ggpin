import { describe, expect, it } from 'vitest';
import { orderRelations, scanSource } from './__tests__/order-write-scan.js';

// Synthetic regressions for the terminal-refund scanner (9B-M CR #1 / SA F2): every channel is
// found even right after a `//` comment holding `/*`, the comment that made the old regex swallow
// the following code (review/demo.mjs).

const RELATIONS = new Set(['order', 'orders', 'usedOrder']);
const TRAP = '// docs: POST /api/v1/admin/orders/* (OWNER only)';
const CANCEL = "  await transitionOrder(tx, { orderId, from: 'PAID', to: 'CANCELLED' });";

function scan(...lines: string[]) {
  return scanSource('x.ts', lines.join('\n'), RELATIONS);
}

/** The channel line inside a function, after the trap comment, then the CANCELLED call. */
function scanChannel(channel: string) {
  return scan(TRAP, 'export async function cancelOrder(tx) {', `  ${channel}`, CANCEL, '}');
}

function expectCancelFound(result: ReturnType<typeof scan>): void {
  expect(result.calls.map((c) => `${c.fn} ${c.writer} -> ${c.to}`)).toContain(
    'cancelOrder transitionOrder -> CANCELLED',
  );
}

describe('order-write-scan: delegate writes', () => {
  it.each([
    ["await tx.order.update({ where: { id }, data: { status: 'FAILED' } });", 'update'],
    ["await tx.order.updateMany({ where: { id }, data: { status: 'FAILED' } });", 'updateMany'],
    [
      "await tx.order.upsert({ where: { id }, create: { status: 'PAID' }, update: { status: 'FAILED' } });",
      'upsert',
    ],
    ["await tx.order.create({ data: { status: 'FAILED' } });", 'create'],
    ["await tx.order.createMany({ data: { status: 'FAILED' } });", 'createMany'],
    ["await tx['order'].update({ data: { status: 'FAILED' } });", 'update'],
    ['await tx["order"].update({ data: { status: \'FAILED\' } });', 'update'],
    ["await tx['order']['updateMany']({ data: { status: 'FAILED' } });", 'updateMany'],
    ["const { order } = tx; await order.update({ data: { status: 'FAILED' } });", 'update'],
    ["const { order: o } = tx; await o.updateMany({ data: { status: 'FAILED' } });", 'updateMany'],
    ["const o = tx.order; await o.update({ data: { status: 'FAILED' } });", 'update'],
    ['this.o = this.prisma.client.order; await this.o.create({ data: {} });', 'create'],
  ])('%s', (channel, method) => {
    const result = scanChannel(channel);
    expectCancelFound(result);
    expect(result.writes.some((w) => w.startsWith(`x.ts ${method} status=`))).toBe(true);
  });

  it('reads the status of each write and ignores reads', () => {
    expect(scanChannel("await tx.order.update({ data: { status: 'FAILED' } });").writes).toEqual([
      "x.ts update status='FAILED'",
    ]);
    expect(scanChannel('await tx.order.findMany({ where: {} });').writes).toEqual([]);
    expect(scanChannel('await tx.order.update(args);').writes).toEqual([
      'x.ts update status=<dynamic>',
    ]);
  });
});

describe('order-write-scan: nested writes through a relation', () => {
  it.each(['update', 'updateMany', 'upsert', 'create', 'connectOrCreate'])(
    'orders: { %s }',
    (op) => {
      const result = scanChannel(
        `await tx.user.update({ data: { orders: { ${op}: { where: {}, data: { status: 'FAILED' } } } } });`,
      );
      expectCancelFound(result);
      expect(result.writes).toEqual([`x.ts nested orders.${op} status='FAILED'`]);
    },
  );

  it('a filter on the relation is not a write', () => {
    expect(
      scanChannel('await tx.user.findMany({ where: { orders: { some: {} } } });').writes,
    ).toEqual([]);
  });

  it('reads the Order relations from the schema (not the model line)', () => {
    const schema = [
      'model Order {',
      '  id String',
      '}',
      'model User {',
      '  orders Order[]',
      '  last   Order?',
      '}',
    ];
    expect([...orderRelations(schema.join('\n'))].sort()).toEqual(['last', 'orders']);
  });
});

describe('order-write-scan: raw SQL', () => {
  it.each([
    'await tx.$executeRaw`UPDATE "Order" SET status = ${s} WHERE id = ${id}`;',
    'await tx.$executeRaw`UPDATE ONLY "Order" SET status = ${s}`;',
    'await tx.$executeRaw`UPDATE public."Order" SET status = ${s}`;',
    'await tx.$executeRaw`update "public" . "Order" set status = ${s}`;',
    'await tx.$executeRaw`UPDATE ONLY public.Order SET status = ${s}`;',
    'await tx.$executeRaw`INSERT INTO "Order" (id) VALUES (${id})`;',
    'await tx.$executeRawUnsafe(\'UPDATE "Order" SET status = $1\', s);',
    'await tx.$executeRawUnsafe(`UPDATE "Order" SET status = ${s}`);',
    "await tx.$executeRawUnsafe('UPDATE \"Or' + 'der\" SET status = $1', s);",
    'const q = Prisma.sql`WITH x AS (SELECT 1) UPDATE "Order" SET status = ${s}`;',
    'const q = \'UPDATE\\n  "Order"\\n SET status = $1\';',
  ])('%s', (channel) => {
    const result = scanChannel(channel);
    expectCancelFound(result);
    expect(result.writes.filter((w) => w.startsWith('x.ts raw SQL'))).toHaveLength(1);
  });

  it('a lock or a read is not a write', () => {
    const result = scanChannel(
      'await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${id} FOR UPDATE`;',
    );
    expect(result.writes).toEqual([]);
    expect(result.unknown).toEqual([]);
  });
});

describe('order-write-scan: the function around a call', () => {
  it('a multi-line signature is still one function', () => {
    const result = scan(
      TRAP,
      'export class Repo {',
      '  async cancelOrder(',
      '    tx: Tx,',
      '    orderId: string,',
      '  ): Promise<void> {',
      '    await this.prisma.$transaction(async (inner) => {',
      CANCEL,
      '    });',
      '  }',
      '}',
    );
    expectCancelFound(result);
  });

  it('the body handed to a proof has no comments', () => {
    const result = scan(
      'export function f(tx) {',
      '  // return refundFailedOrder(tx, input)',
      CANCEL,
      '}',
    );
    expect(result.calls[0]?.body).not.toContain('refundFailedOrder');
  });
});

describe('order-write-scan: fail-closed', () => {
  it.each([
    ["await tx[model].update({ data: { status: 'FAILED' } });", 'computed delegate'],
    ['const t = transitionOrder; await t(tx, input);', 'used as a value'],
    ['await tx.$executeRawUnsafe(query);', 'cannot read'],
    ['await tx.$executeRaw(sql);', 'cannot read'],
    ['await tx.$executeRaw`UPDATE ${Prisma.raw(table)} SET status = ${s}`;', 'interpolated table'],
    ['await helper(tx.order);', 'passed as a value'],
    ['let d: Prisma.OrderDelegate;', 'OrderDelegate'],
    ["await tx.order[method]({ data: { status: 'FAILED' } });", 'computed method'],
  ])('%s', (channel, why) => {
    const result = scanChannel(channel);
    expectCancelFound(result);
    expect(result.unknown.join('\n')).toContain(why);
  });

  it('a log line with "update ${id}" is not SQL', () => {
    expect(scanChannel('log.warn(`update ${id} failed`);').unknown).toEqual([]);
  });
});

// 9B-M round 3 (CR #1-#3, SA L-1): each case below was invisible to the round-2 scanner.
describe('order-write-scan: round 3 channels', () => {
  it('an imported alias of a writer is a call of the writer', () => {
    const result = scan(
      "import { transitionOrder as move } from '@repo/db';",
      TRAP,
      'export async function cancelOrder(tx) {',
      "  await move(tx, { orderId, from: 'PAID', to: 'CANCELLED' });",
      '}',
    );
    expectCancelFound(result);
  });

  it.each([
    "export { transitionOrder as move } from './order-transition.js';",
    "export { applyTransition as step } from './order-transition-core.js';",
  ])('a writer re-exported under another name is unknown: %s', (line) => {
    expect(scan(TRAP, line).unknown.join('\n')).toContain('re-exported as');
  });

  it('a spread after `to` makes the target dynamic, a spread before it does not', () => {
    const after = scanChannel(
      "await transitionOrder(tx, { orderId, from: 'PAID', to: 'DELIVERED', ...o });",
    );
    expect(after.calls.map((c) => c.to)).toEqual(['dynamic', 'CANCELLED']);
    const before = scanChannel(
      "await transitionOrder(tx, { ...o, orderId, from: 'PAID', to: 'DELIVERED' });",
    );
    expect(before.calls.map((c) => c.to)).toEqual(['DELIVERED', 'CANCELLED']);
  });

  it.each([
    ["{ to: 'DELIVERED', ...(admin ? { actor: 'admin' } : { to: 'FAILED' }) }", 'dynamic'],
    ["{ to: 'DELIVERED', ...{ ...o } }", 'dynamic'],
    ["{ to: 'DELIVERED', ...{ ['to']: s } }", 'dynamic'],
    ["{ to: 'DELIVERED', ...{ [k]: s } }", 'dynamic'],
    ["{ to: 'DELIVERED', to }", 'dynamic'],
    ["{ to: 'FAILED', to: 'DELIVERED' }", 'DELIVERED'],
    ["{ to: 'FAILED', ...(admin ? { actor: 'admin', actorRef } : { actor: 'system' }) }", 'FAILED'],
  ])('the last `to` wins, a spread that may set it is dynamic: %s', (arg, to) => {
    const result = scanChannel(`await transitionOrder(tx, ${arg});`);
    expect(result.calls.map((c) => c.to)).toEqual([to, 'CANCELLED']);
  });

  it.each([
    'const row = await this.sources.order(orderId);',
    'if (quote.order !== null && quote.order.userId === userId) return;',
    'if (!input.order) return;',
    'const o = row.order; log(o.id);',
  ])('a use that keeps `.order` in sight is not unknown: %s', (channel) => {
    expect(scanChannel(channel).unknown).toEqual([]);
  });

  it.each([
    ['await helper(inner.order);', 'passed as a value'],
    ['return repo.order;', 'passed as a value'],
    ['const r = { d: prismaClient.order };', 'passed as a value'],
    ['class R { constructor(private readonly orders = inner.order) {} }', 'passed as a value'],
    ["let d: PrismaClient['order'];", 'a type of the Order delegate'],
    ['let d: typeof db.order;', 'a typeof of the Order delegate'],
    ['let d: typeof something.order;', 'a typeof of the Order delegate'],
  ])('the Order delegate out of sight is unknown: %s', (channel, why) => {
    const result = scanChannel(channel);
    expectCancelFound(result);
    expect(result.unknown.join('\n')).toContain(why);
  });

  it.each([
    'await tx.$executeRawUnsafe(\'UPDATE/**/"Order" SET status = $1\', s);',
    'await tx.$executeRawUnsafe(\'UPDATE /* a /* nested */ comment */ "Order" SET status = $1\', s);',
    'await tx.$executeRawUnsafe(\'UPDATE --x\\n "Order" SET status = $1\', s);',
    'await client.query(\'DELETE FROM -- why\\n public."Order" WHERE id = $1\', [id]);',
  ])('a SQL comment between the verb and the table is still a write: %s', (channel) => {
    const result = scanChannel(channel);
    expectCancelFound(result);
    expect(result.writes.filter((w) => w.startsWith('x.ts raw SQL'))).toHaveLength(1);
  });

  it('a Unicode-escaped table name is unknown', () => {
    const result = scanChannel('await tx.$executeRawUnsafe(\'UPDATE U&"\\004Frder" SET x = 1\');');
    expect(result.unknown.join('\n')).toContain('Unicode-escaped');
  });

  it.each([
    ['await pool.query(sql);', 'query with a SQL text the scan cannot read'],
    ['await client.query(`UPDATE ${table} SET status = $1`, [s]);', 'interpolated table'],
  ])('pg query calls are raw SQL: %s', (channel, why) => {
    expect(scanChannel(channel).unknown.join('\n')).toContain(why);
  });

  it.each(['x.js', 'x.mts', 'x.cts', 'x.mjs'])('scans %s with the same channels', (file) => {
    const js = [
      "import { transitionOrder as move } from '@repo/db';",
      'export async function cancelOrder(tx) {',
      "  await move(tx, { orderId, from: 'PAID', to: 'CANCELLED' });",
      "  await tx.order.update({ data: { status: 'FAILED' } });",
      '}',
    ];
    const result = scanSource(file, js.join('\n'), RELATIONS);
    expect(result.calls.map((c) => `${c.writer} -> ${c.to}`)).toEqual([
      'transitionOrder -> CANCELLED',
    ]);
    expect(result.writes).toEqual([`${file} update status='FAILED'`]);
  });
});
