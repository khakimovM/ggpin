import { describe, expect, it } from 'vitest';
import { scanMigrationSql, scanSource } from './__tests__/order-write-scan.js';

// 9B-M round 4 (the last scanner round; the real guarantee is the p9 S10 DB trigger): each case
// below was invisible to the round-3 scanner (review/fn3.mts, fn4.mts).

const RELATIONS = new Set(['order', 'orders', 'usedOrder']);

function scan(...lines: string[]) {
  return scanSource('x.ts', lines.join('\n'), RELATIONS);
}

function seen(result: ReturnType<typeof scan>): string[] {
  return [
    ...result.calls.map((c) => `${c.writer} -> ${c.to}`),
    ...result.writes,
    ...result.unknown,
  ];
}

describe('round 4 CR #1: a writer read off a namespace is a value', () => {
  it.each([
    "import * as db from '@repo/db'; const move = db.transitionOrder;",
    "import * as db from '@repo/db'; const move = db['applyTransition'];",
    "import * as db from '@repo/db'; register({ step: db.transitionOrder });",
  ])('%s', (line) => {
    expect(scan(line).unknown.join('\n')).toContain('used as a value');
  });

  it('a namespace call is still a call', () => {
    const result = scan(
      "import * as db from '@repo/db';",
      "export async function f(tx) { await db.transitionOrder(tx, { orderId, to: 'CANCELLED' }); }",
    );
    expect(result.calls.map((c) => c.to)).toEqual(['CANCELLED']);
    expect(result.unknown).toEqual([]);
  });
});

describe('round 4 CR #2: an alias of the delegate handed on is unknown', () => {
  it.each([
    ['const o = tx.order; helper(o);', 'an alias of the Order delegate'],
    ['const { order } = tx; helper(order);', 'an alias of the Order delegate'],
    ['const { order: d } = tx; return d;', 'an alias of the Order delegate'],
    ['const o = tx.order; const p = o; p.update({ data: {} });', 'an alias of the Order delegate'],
    ['this.o = tx.order; helper(this.o);', 'the Order delegate passed as a value'],
    ['h.d = tx.order;', 'the Order delegate passed as a value'],
    ['let o; (o = tx.order) === null; helper(o);', 'the Order delegate passed as a value'],
    ['if (tx.order === (h.d = tx.order)) {}', 'the Order delegate passed as a value'],
  ])('%s', (line, why) => {
    expect(scan(`export function f(tx, h) { ${line} }`).unknown.join('\n')).toContain(why);
  });

  it.each([
    "const o = tx.order; await o.update({ data: { status: 'FAILED' } });",
    'let o; o = tx.order; if (o !== null && !o) return;',
  ])('a use that keeps the alias in sight is not unknown: %s', (line) => {
    expect(scan(`export async function f(tx) { ${line} }`).unknown).toEqual([]);
  });
});

describe('round 4 CR #3: SQL strings and comments together', () => {
  it.each([
    'tx.$executeRaw`UPDATE "Setting" SET value = \'--\'; UPDATE/**/"Order" SET status=\'FAILED\'`',
    'tx.$executeRawUnsafe(`UPDATE "Setting" SET value = \'/*\'; UPDATE --c\n "Order" SET a = 1`)',
    'tx.$executeRawUnsafe(`SELECT $$--$$; UPDATE/**/"Order" SET a = 1`)',
    "tx.$executeRawUnsafe(`SELECT E'\\\\'--'; UPDATE/**/\"Order\" SET a = 1`)",
    'tx.$executeRaw`DO $$ BEGIN UPDATE "Order" SET status = 1; END $$`',
  ])('%s', (call) => {
    expect(scan(`export const q = (tx) => ${call};`).writes).toHaveLength(1);
  });

  it('a string that only mentions UPDATE is not a write', () => {
    expect(scan("export const q = (tx) => tx.$queryRaw`SELECT 'UPDATE' || x`;").writes).toEqual([]);
  });
});

describe('round 4 CR #4: a computed name after `to`', () => {
  it.each([
    ["{ orderId, to: 'DELIVERED', [k]: 'CANCELLED' }", 'dynamic'],
    ["{ orderId, to: 'DELIVERED', ['to']: 'CANCELLED' }", 'CANCELLED'],
    ["{ orderId, to: 'DELIVERED', [`to`]: s }", 'dynamic'],
    ["{ orderId, [k]: 'X', to: 'DELIVERED' }", 'DELIVERED'],
  ])('%s', (arg, to) => {
    const result = scan(`export async function f(tx, k, s) { await transitionOrder(tx, ${arg}); }`);
    expect(seen(result)).toEqual([`transitionOrder -> ${to}`]);
  });
});

describe('round 4 CR #6: DB routines in migrations', () => {
  it.each([
    [
      'CREATE FUNCTION f() RETURNS trigger AS $$\nBEGIN\n  NEW."status" := \'FAILED\';\n  RETURN NEW;\nEND $$ LANGUAGE plpgsql;',
      'FUNCTION f: assigns NEW.status',
    ],
    [
      'CREATE OR REPLACE FUNCTION g() RETURNS void AS \'UPDATE "Order" SET status = 1\' LANGUAGE sql;',
      'FUNCTION g: writes Order',
    ],
    [
      'CREATE FUNCTION h() RETURNS void AS $f$ BEGIN UPDATE /* x */ public."Order" SET a = 1; END $f$ LANGUAGE plpgsql;',
      'FUNCTION h: writes Order',
    ],
    [
      "CREATE PROCEDURE p() AS $$ BEGIN EXECUTE format('UPDATE %I SET a = 1', t); END $$ LANGUAGE plpgsql;",
      'PROCEDURE p: dynamic SQL (EXECUTE)',
    ],
    [
      'CREATE RULE r AS ON INSERT TO "X" DO ALSO UPDATE "Order" SET status = \'FAILED\';',
      'RULE r: writes Order',
    ],
  ])('%s', (sql, why) => {
    expect(scanMigrationSql('m.sql', sql)).toEqual([`m.sql ${why}`]);
  });

  it('a guard that only compares NEW.status, and a trigger running a function, are not listed', () => {
    const sql = [
      'CREATE FUNCTION guard() RETURNS trigger AS $$',
      'BEGIN',
      "  IF NEW.\"status\" = 'PAID' THEN RAISE EXCEPTION 'no'; END IF;",
      '  RETURN NEW;',
      'END $$ LANGUAGE plpgsql;',
      'CREATE TRIGGER "Order_guard" BEFORE INSERT OR UPDATE ON "Order"',
      '  FOR EACH ROW EXECUTE FUNCTION guard();',
      'UPDATE "Order" SET status = \'PAID\' WHERE false;',
    ].join('\n');
    expect(scanMigrationSql('m.sql', sql)).toEqual([]);
  });
});
