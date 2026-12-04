import { expect } from 'vitest';
import type { OrderStatus } from '@repo/shared';
import type { Prisma } from '../src/index';
import { quarantineOrderAfterRestore, type QuarantineOperator } from '../src/index';
import { db } from './client';

type Tx = Prisma.TransactionClient;

/** The owner CLI with a verified code: the only operator the restore quarantine takes. */
export const QUARANTINE_OPERATOR: QuarantineOperator = {
  type: 'CLI',
  id: 'e2e-owner',
  ip: '203.0.113.9',
  osUser: 'e2e-os-user',
  otpVerified: true,
};

/** The restore quarantine of one order in its own transaction, as the owner CLI runs it. */
export const quarantineNow = (orderId: string) =>
  db.$transaction((tx) =>
    quarantineOrderAfterRestore(tx, {
      orderId,
      operator: QUARANTINE_OPERATOR,
      reason: 'restored from the 03:00 backup',
      before: null,
    }),
  );

/** The statuses whose move into NEEDS_REVIEW belongs to the restore quarantine alone. */
export const QUARANTINE_ONLY: readonly OrderStatus[] = ['PAID', 'QUEUED', 'HELD'];

/**
 * The audit row Order_quarantine_audit_check wants at COMMIT for a move out of `from`, as the
 * helper writes it; `after` overrides break one field at a time.
 */
export function quarantineAudit(
  tx: Tx,
  orderId: string,
  from: OrderStatus,
  overrides: { actorType?: string; after?: Record<string, unknown> } = {},
) {
  return tx.auditLog.create({
    data: {
      actorType: overrides.actorType ?? 'CLI',
      // An ADMIN row always names its AdminUser (AuditLog_actor_check, p9).
      actorId: overrides.actorType === 'ADMIN' ? 'admin-panel-owner' : null,
      action: 'ORDER_RESTORE_QUARANTINE',
      targetType: 'Order',
      targetId: orderId,
      after: {
        from,
        operator: { type: 'CLI', id: 'e2e-owner', role: 'OWNER' },
        otpVerified: true,
        ...overrides.after,
      },
    },
  });
}

/**
 * A deferred check (Order_quarantine_*_check) refused the COMMIT of an interactive transaction: the
 * driver reports it without the SQLSTATE, so the message names the rule (as order-deferred-guards).
 */
export async function expectCommitRefused(promise: Promise<unknown>, fragment: string) {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, fragment).toBeInstanceOf(Error);
  expect((error as Error).message).toContain(fragment);
}
