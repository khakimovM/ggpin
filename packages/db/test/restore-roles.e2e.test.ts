import { describe, expect, it } from 'vitest';
import { deliverQuarantinedOrder, quarantineOrderAfterRestore } from '../src/index';
import { paidOrder } from './order-fixtures';
import { asRole, failure, productionPrivileges, type Runtime } from './production-roles';
import { QUARANTINE_OPERATOR, quarantineNow } from './quarantine-fixtures';

// Review B1 / M1 (owner 2026-12-04): the restore quarantine and the restore delivery under the
// PRODUCTION privileges (production-roles.ts: grants.sql applied to fresh roles in a rolled-back
// transaction).

let seq = 0;

const quarantineAs = (role: Runtime, orderId: string) =>
  asRole(role, (tx) =>
    quarantineOrderAfterRestore(tx, {
      orderId,
      operator: QUARANTINE_OPERATOR,
      reason: 'restored from the 03:00 dump',
      before: null,
    }),
  );

const deliverAs = (role: Runtime, orderId: string) =>
  asRole(role, (tx) =>
    deliverQuarantinedOrder(tx, {
      orderId,
      evidence: { kind: 'FRAGMENT', ref: `req-${String(process.pid)}-${String(++seq)}` },
      operator: QUARANTINE_OPERATOR,
      reason: 'Fragment shows it delivered',
    }),
  );

describe('restore quarantine and delivery under the production roles (B1)', () => {
  it('the parsed grants.sql carries the attempt policies (the test reads the real file)', () => {
    const statements = productionPrivileges({ api: 'a', fulfillment: 'f', bankfeed: 'b' }, 'x');
    expect(
      statements.some(
        (s) => s.includes('attempt_insert_api_x') && s.includes("'RESTORE_EVIDENCE'"),
      ),
    ).toBe(true);
    expect(statements).toContain('ALTER TABLE "FulfillmentAttempt" ENABLE ROW LEVEL SECURITY;');
  });

  it('ggpin_api (the ops CLI) quarantines and delivers', async () => {
    const paid = await paidOrder('QUEUED');
    expect(failure(await quarantineAs('api', paid.order.id))).toBe('undefined');
    const parked = await paidOrder('PAID');
    await quarantineNow(parked.order.id);
    expect(failure(await deliverAs('api', parked.order.id))).toBe('undefined');
  });

  it('ggpin_api inserts no other attempt than RESTORE_EVIDENCE', async () => {
    const { order } = await paidOrder('PROCESSING');
    const error = await asRole('api', (tx) =>
      tx.fulfillmentAttempt.create({
        data: {
          orderId: order.id,
          attemptNo: 1,
          adapter: 'FRAGMENT',
          status: 'SENDING',
          request: {},
        },
      }),
    );
    expect(failure(error)).toContain('row-level security');
  });

  it('ggpin_fulfillment can neither quarantine nor deliver (the audit rows and the attempt are refused)', async () => {
    const paid = await paidOrder('QUEUED');
    expect(failure(await quarantineAs('fulfillment', paid.order.id))).toContain(
      'row-level security',
    );
    const parked = await paidOrder('PAID');
    await quarantineNow(parked.order.id);
    expect(failure(await deliverAs('fulfillment', parked.order.id))).toContain(
      'row-level security',
    );
  });

  it('M1: ggpin_fulfillment cannot take the reason off a quarantined order', async () => {
    const parked = await paidOrder('HELD');
    await quarantineNow(parked.order.id);
    for (const statusReason of [null, 'CONFIRM_TIMEOUT'] as const) {
      const error = await asRole('fulfillment', (tx) =>
        tx.order.update({ where: { id: parked.order.id }, data: { statusReason } }),
      );
      expect(failure(error)).toContain('not changed while the status stays');
    }
  });
});
