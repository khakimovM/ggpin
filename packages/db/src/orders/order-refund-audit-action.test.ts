import { readFileSync } from 'node:fs';
import { ORDER_REFUND_AUDIT_ACTION } from '@repo/shared';
import { describe, expect, it } from 'vitest';

// Code review #6 (S6-C): the trigger that lets a DELIVERED order become REFUNDED looks for an
// audit row whose action is a literal in the migration. The code writes the shared constant, so
// the two must never drift apart (a rename on one side would refuse every owner refund at COMMIT).
const migration = readFileSync(
  new URL('../../prisma/migrations/20261128100000_p11_ledger_links/migration.sql', import.meta.url),
  'utf8',
);

function auditCheckBody(): string {
  const start = migration.indexOf('CREATE FUNCTION ggpin_order_delivered_refund_audit_check()');
  const end = migration.indexOf('$$;', start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return migration.slice(start, end);
}

describe('ORDER_REFUND_AUDIT_ACTION and migration 12', () => {
  it('the trigger function compares a."action" with exactly the shared constant', () => {
    const literals = [...auditCheckBody().matchAll(/a\."action" = '([^']*)'/g)].map((m) => m[1]);
    expect(literals).toEqual([ORDER_REFUND_AUDIT_ACTION]);
  });

  it('the constant is the name the owner refunds are written with', () => {
    expect(ORDER_REFUND_AUDIT_ACTION).toBe('ORDER_REFUND');
  });
});
