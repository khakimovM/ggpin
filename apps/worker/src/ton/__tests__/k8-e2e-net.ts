import type { PrismaClient } from '@repo/db';
import {
  COMPROMISE_FINDING,
  COMPROMISE_PROOF_KIND,
  ROTATION_CLOSED_KEY,
  TON_WALLET_AUDIT_TARGET,
  TON_WALLET_ROTATED_ACTION,
} from '@repo/shared';

// K8 safety net of the worker e2e harnesses (CR M2). An open SENT_ELSEWHERE incident on the
// shared `_test` database holds EVERY later payout (that is the guard's job), so a test that
// failed before closing its own incident would fail every suite after it with a puzzling HELD.
// - Before a suite: open incidents left on the database are closed with a test closing row, only
//   on a database whose name ends in `_test` (asserted here again), with a line in the output.
// - After a TON e2e test: a payout HELD WALLET_COMPROMISED that the test did not expect fails it
//   with a message that names the cause and the open incidents.

const CLOSING_TARGET = `0:${'0'.repeat(64)}`;

function databaseName(databaseUrl: string): string {
  return decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ''));
}

/** The incident rows no CLI TON_WALLET_ROTATED row closes (oldest first). */
export async function openIncidentIds(db: PrismaClient): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT a."id" FROM "AuditLog" a
    WHERE a."action" = 'ORDER_REVIEW_RESOLVE'
      AND a."targetType" = 'Order'
      AND a."after" -> 'proof' ->> 'kind' = ${COMPROMISE_PROOF_KIND}
      AND a."after" -> 'proof' ->> 'finding' = ${COMPROMISE_FINDING}
      AND NOT EXISTS (
        SELECT 1 FROM "AuditLog" r
        WHERE r."action" = ${TON_WALLET_ROTATED_ACTION}
          AND r."targetType" = ${TON_WALLET_AUDIT_TARGET}
          AND r."actorType" = 'CLI'
          AND r."after" -> ${ROTATION_CLOSED_KEY}::text @> jsonb_build_array(a."id")
      )
    ORDER BY a."createdAt", a."id"`;
  return rows.map((row) => row.id);
}

/** Closes the open incidents an earlier run left behind (a `_test` database only). */
export async function closeLeftoverIncidents(db: PrismaClient, databaseUrl: string): Promise<void> {
  const name = databaseName(databaseUrl);
  if (!name.endsWith('_test')) {
    throw new Error(`K8 e2e net: refusing to close incidents on "${name}" (not a _test database)`);
  }
  const ids = await openIncidentIds(db);
  if (ids.length === 0) return;
  console.warn(
    `K8 e2e net: ${String(ids.length)} open SENT_ELSEWHERE incident(s) on ${name} left by an ` +
      `earlier test (it failed before closing its own?): closed now with a test row: ${ids.join(', ')}`,
  );
  await db.auditLog.create({
    data: {
      actorType: 'CLI',
      action: TON_WALLET_ROTATED_ACTION,
      targetType: TON_WALLET_AUDIT_TARGET,
      targetId: CLOSING_TARGET,
      after: { [ROTATION_CLOSED_KEY]: ids, e2eSafetyNet: true },
      reason: 'e2e: K8 safety net closes leftover incidents',
    },
  });
}

/** Why a test's payouts were held by K8 (null when none was), for the test's failure message. */
export async function compromiseHoldMessage(
  db: PrismaClient,
  orderIds: readonly string[],
): Promise<string | null> {
  if (orderIds.length === 0) return null;
  const held = await db.fulfillmentAttempt.findMany({
    where: { orderId: { in: [...orderIds] }, error: 'WALLET_COMPROMISED' },
    select: { orderId: true },
  });
  if (held.length === 0) return null;
  const open = await openIncidentIds(db);
  return (
    `K8: payout(s) of order(s) ${held.map((a) => a.orderId).join(', ')} came back HELD ` +
    'WALLET_COMPROMISED: an open SENT_ELSEWHERE incident on this database stopped the signing, ' +
    `not the code under test. Open incidents now: ${open.length === 0 ? 'none' : open.join(', ')}. ` +
    'A test that writes an incident must close it in a finally (a TON_WALLET_ROTATED row).'
  );
}
