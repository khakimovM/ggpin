import { Logger } from '@nestjs/common';
import type { Tx } from '@repo/db';
import {
  COMPROMISE_FINDING,
  COMPROMISE_PROOF_KIND,
  ROTATION_CLOSED_KEY,
  TON_COMPROMISE_LOCK_KEY,
  TON_WALLET_AUDIT_TARGET,
  TON_WALLET_ROTATED_ACTION,
} from '@repo/shared';
import { heldNotices, type TonNotice } from './ton-notices';
import { hold, holdReasonOf } from './ton-sign-guards';
import type { StoreRequest } from './ton-transfer.repository';

// K8 (owner 2026-12-08, packages/shared orders/wallet-rotation.ts): an owner resolved a
// CONSUMED_UNMATCHED transfer as SENT_ELSEWHERE, so value left the hot wallet to an address that
// is not ours and the key must be taken as someone else's. From that commit on the worker signs
// NOTHING (order payouts and the self-test alike) while such an incident is open, checked inside
// the signing transaction (ton-transfer.repository.ts storeIn, under the order and attempt row
// locks and the wallet lock, after `gate` and the PAY_ADDRESS_NOT_ALLOWED hold), before any other
// check. It first takes the K8 advisory lock SHARED (TON_COMPROMISE_LOCK_KEY, security audit L-2):
// the SENT_ELSEWHERE resolution takes it EXCLUSIVE, so an incident is never committed beside a
// signature that did not see it. An incident is open while
// - no TON_WALLET_ROTATED row of the owner CLI (`ton:wallet-rotated`) lists it as closed, OR
// - its transfer was signed by THIS wallet: a compromised wallet is never signed with again, even
//   after the owner closed the incident (the CLI refuses the old address; this is the worker's own
//   fence if the env still names the old wallet).
// Fail-closed: a row whose proof names no transfer, or a transfer the database does not have, stays
// open until the owner closes it. A test that writes such a row must close it (ROTATED row), or
// every later payout on the same database is held: that is the point of the guard.

const logger = new Logger('TonWalletCompromise');

/** Nothing was signed: an open incident (its transfer, when the proof names one). */
export interface Compromised {
  readonly kind: 'COMPROMISED';
  readonly transferId: string | null;
}

export interface OpenIncident {
  readonly auditId: string;
  readonly transferId: string | null;
}

// Address equality stands for key equality here (security audit L-3): the worker derives exactly
// ONE address per key (ton-wallet.ts: W5R1, subwallet 0, workchain 0, the network's id), pinned by
// ton-wallet-identity.spec.ts. Another subwallet or version of a compromised key would be a new
// address this check does not know.

/** The oldest open incident for this wallet (raw address), or null when signing may go on. */
export async function openCompromise(
  tx: Pick<Tx, '$queryRaw'>,
  walletAddress: string,
): Promise<OpenIncident | null> {
  const rows = await tx.$queryRaw<OpenIncident[]>`
    SELECT a."id" AS "auditId", a."after" -> 'proof' ->> 'transferId' AS "transferId"
    FROM "AuditLog" a
    LEFT JOIN "TonTransfer" t ON t."id" = a."after" -> 'proof' ->> 'transferId'
    WHERE a."action" = 'ORDER_REVIEW_RESOLVE'
      AND a."targetType" = 'Order'
      AND a."after" -> 'proof' ->> 'kind' = ${COMPROMISE_PROOF_KIND}
      AND a."after" -> 'proof' ->> 'finding' = ${COMPROMISE_FINDING}
      AND (
        t."walletAddress" = ${walletAddress}
        OR NOT EXISTS (
          SELECT 1 FROM "AuditLog" r
          WHERE r."action" = ${TON_WALLET_ROTATED_ACTION}
            AND r."targetType" = ${TON_WALLET_AUDIT_TARGET}
            AND r."actorType" = 'CLI'
            AND r."after" -> ${ROTATION_CLOSED_KEY}::text @> jsonb_build_array(a."id")
        )
      )
    ORDER BY a."createdAt", a."id"
    LIMIT 1`;
  return rows[0] ?? null;
}

/**
 * How long the signing transaction waits for the K8 shared lock (security audit L-a). The server
 * runs with lock_timeout = 0 (deploy/postgres/postgresql.conf) and Prisma's transaction timeout is
 * a client-side timer only, so without this a session holding the lock EXCLUSIVE (a compromised
 * role's session-level pg_advisory_lock) would stall every signature forever. Past the wait the
 * lock statement fails 55P03, the transaction rolls back with nothing signed, and the repository
 * answers BUSY (the job retries with its backoff). Below SIGN_TX.timeout, so 55P03 and
 * not the client timer ends the wait.
 */
export const COMPROMISE_LOCK_WAIT_MS = 5_000;

/**
 * Options of the signing transaction (TonTransferRepository.signAndStore). Prisma's default 5 s
 * timer would fire before COMPROMISE_LOCK_WAIT_MS plus the transaction's own statements, so a held
 * incident lock would end as an expired transaction instead of 55P03; 15 s is the longest Prisma
 * timer the worker uses (worker-session-timeouts.ts).
 */
export const SIGN_TX = { maxWait: 2_000, timeout: 15_000 } as const;

/**
 * The K8 advisory lock, SHARED, with a transaction-local lock_timeout around it only: the session's
 * own value (0) is read first and put back right after, so the later statements of the signing
 * transaction (the transfer insert waiting for a twin's uncommitted row behind the wallet fence)
 * keep exactly the waits they had before. On 55P03 nothing needs restoring: the transaction is gone.
 */
async function lockCompromiseShared(tx: Pick<Tx, '$queryRaw' | '$executeRaw'>): Promise<void> {
  const rows = await tx.$queryRaw<{ previous: string }[]>`
    SELECT current_setting('lock_timeout') AS "previous"`;
  const previous = rows[0]?.previous;
  if (typeof previous !== 'string') throw new Error('lock_timeout could not be read');
  const wait = `${String(COMPROMISE_LOCK_WAIT_MS)}ms`;
  await tx.$queryRaw`SELECT set_config('lock_timeout', ${wait}, true) AS "lockTimeout"`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${TON_COMPROMISE_LOCK_KEY}, 0))`;
  await tx.$queryRaw`SELECT set_config('lock_timeout', ${previous}, true) AS "lockTimeout"`;
}

/**
 * The signing transaction's K8 check, under the shared advisory lock (it takes the whole request, like orderSignRefusal: the
 * terminal-refund scan reads a member named `order` handed on as the Prisma delegate). An open
 * incident: an ORDER payout's attempt fails WALLET_COMPROMISED and the order is HELD
 * (ADAPTER_ERROR, never released by the reconciler); the self-test is refused. Null: go on.
 * The lock not had within COMPROMISE_LOCK_WAIT_MS: 55P03 is thrown (TonTransferRepository maps it
 * to BUSY).
 */
export async function walletCompromiseRefusal(
  tx: Tx,
  request: StoreRequest,
): Promise<Compromised | null> {
  await lockCompromiseShared(tx);
  const open = await openCompromise(tx, request.walletAddress);
  if (open === null) return null;
  logger.error(
    `nothing signed: SENT_ELSEWHERE incident ${open.auditId} is open (ton:wallet-rotated closes it)`,
  );
  const order = request.order;
  if (order !== null) await hold(tx, order.orderId, order.attemptId, 'WALLET_COMPROMISED');
  return { kind: 'COMPROMISED', transferId: open.transferId };
}

/**
 * What an order held by an open incident tells: the hold's own notices (customer "being checked",
 * owner `held`, grouped per reason and hour of the hold `heldAtMs` since K6: `ADAPTER_ERROR_<hour>`)
 * and the CRITICAL `tonWalletCompromised` with refId `<transferId>_<attemptId>` (the incident's
 * transfer, read back as the subject; once per held attempt, the resolution's own alert keeps the
 * plain transfer id). No transfer named: the hold's notices only.
 */
export function compromisedNotices(
  orderId: string,
  attemptId: string,
  transferId: string | null,
  heldAtMs: number,
): TonNotice[] {
  const notices = heldNotices(orderId, holdReasonOf('WALLET_COMPROMISED'), heldAtMs);
  if (transferId === null) return notices;
  return [
    ...notices,
    { kind: 'ALERT', alert: 'tonWalletCompromised', refId: `${transferId}_${attemptId}` },
  ];
}
