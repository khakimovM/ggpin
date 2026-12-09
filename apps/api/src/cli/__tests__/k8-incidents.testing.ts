import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@repo/db';
import { TON_WALLET_AUDIT_TARGET, TON_WALLET_ROTATED_ACTION } from '@repo/shared';

// K8 test helpers of the owner CLI suites. An open SENT_ELSEWHERE incident on the shared `_test`
// database holds every payout of the worker suites that run after these, so a test that writes
// one closes it in a `finally` / `afterEach` (CR M1), through the same row the owner CLI writes.

/** A TON_WALLET_ROTATED row (CLI) closing these incident rows; nothing for an empty list. */
export async function closeIncidents(db: PrismaClient, auditIds: readonly string[]): Promise<void> {
  if (auditIds.length === 0) return;
  await db.auditLog.create({
    data: {
      actorType: 'CLI',
      action: TON_WALLET_ROTATED_ACTION,
      targetType: TON_WALLET_AUDIT_TARGET,
      targetId: `0:${randomBytes(32).toString('hex')}`,
      after: { closedAuditIds: [...auditIds] },
      reason: 'e2e: K8 incident closed by the test',
    },
  });
}

/** Closes the order's review-resolution row as an incident, when one was written. */
export async function closeOrderIncident(db: PrismaClient, orderId: string): Promise<void> {
  const rows = await db.auditLog.findMany({
    where: { targetId: orderId, action: 'ORDER_REVIEW_RESOLVE' },
    select: { id: true },
  });
  await closeIncidents(
    db,
    rows.map((row) => row.id),
  );
}

/** CRC16-XMODEM of a user-friendly address (independent of the code under test). */
function crc16(bytes: Buffer): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** The bounceable mainnet user-friendly (base64url) spelling of a raw basechain address. */
export function friendlyOf(raw: string): string {
  const body = Buffer.concat([Buffer.from([0x11, 0x00]), Buffer.from(raw.slice(2), 'hex')]);
  const crc = Buffer.alloc(2);
  crc.writeUInt16BE(crc16(body));
  return Buffer.concat([body, crc]).toString('base64url');
}
