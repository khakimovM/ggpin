import type { SessionTimeouts } from '@repo/db';

/**
 * The API's own database session limits (9-B M-1, D-70 Q4). Constants, not env: a test proves them
 * (`SHOW` in prisma-session-timeouts.e2e-spec.ts) and no deploy can switch them off by mistake.
 *
 * - `statement_timeout` 20 s: PostgreSQL cancels one statement itself (SQLSTATE 57014) even when
 *   Node is stuck and Prisma's interactive-transaction timer (a Node timer) never fires. Above the
 *   longest wait a request statement makes by design: a tombstone insert waiting for a card write
 *   (4 s start + 15 s transaction, admin-write-void.service.ts).
 * - `idle_in_transaction_session_timeout` 30 s: a transaction left open with no statement (a hung
 *   process holding row locks) is ended by the server.
 *
 * The worker passes nothing: its reconcilers and price sync may legitimately run longer.
 */
export const API_SESSION_TIMEOUTS = {
  statementTimeoutMs: 20_000,
  idleInTransactionSessionTimeoutMs: 30_000,
} as const satisfies SessionTimeouts;
