import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The two voucher migrations (D-115) run on a live database: they may only add, and neither may lock
// both busy tables. Read from the SQL itself, without the comments and the function bodies.

const statementsOf = (name: string): string[] =>
  readFileSync(new URL(`../../prisma/migrations/${name}/migration.sql`, import.meta.url), 'utf8')
    .replace(/--.*$/gm, '')
    .replace(/\$\$[\s\S]*?\$\$/g, '$$')
    .split(';')
    .map((statement) => statement.replace(/\s+/g, ' ').trim())
    .filter((statement) => statement !== '');

const base = statementsOf('20261217100000_voucher_base');
const delivery = statementsOf('20261217100100_voucher_delivery_guard');

/** Everything a migration of this kind may do. A column without a default rewrites no row. */
const ADDS_ONLY = [
  /^SET lock_timeout = '5s'$/,
  /^ALTER TABLE "Voucher" ADD COLUMN "\w+" (TEXT|INTEGER|TIMESTAMP\(3\))(, ADD COLUMN "\w+" (TEXT|INTEGER|TIMESTAMP\(3\)))*$/,
  /^ALTER TABLE "Voucher" ADD CONSTRAINT "Voucher_\w+" (CHECK|FOREIGN KEY) /,
  /^CREATE UNIQUE INDEX "Voucher_attemptId_key" /,
  /^CREATE FUNCTION ggpin_\w+\(\) RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp /,
  /^CREATE (CONSTRAINT )?TRIGGER "(Voucher|Order)_\w+" /,
];

describe('the voucher migrations', () => {
  it.each([
    ['voucher_base', base],
    ['voucher_delivery_guard', delivery],
  ])('%s only adds, and gives up after 5 seconds of waiting for a lock', (_name, statements) => {
    expect(statements[0]).toBe(`SET lock_timeout = '5s'`);
    for (const statement of statements) {
      expect(
        ADDS_ONLY.some((rule) => rule.test(statement)),
        statement,
      ).toBe(true);
    }
  });

  it('never lock "Order" and "FulfillmentAttempt" in one transaction', () => {
    expect(base.join('\n')).not.toContain('"Order"');
    expect(delivery.join('\n')).not.toContain('"FulfillmentAttempt"');
  });
});
