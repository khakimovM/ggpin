import type { SessionTimeouts } from '@repo/db';

/**
 * The worker's own database session limit (9B-M item 11, owner 2026-11-29). A constant, not env:
 * a test proves it (`SHOW` in prisma-session-timeouts.e2e-spec.ts) and no deploy can switch it off.
 *
 * - `idle_in_transaction_session_timeout` 120 s: a transaction left open with no statement (a hung
 *   process holding row locks, e.g. a card lock or an order row) is ended by the server. No worker
 *   transaction waits on anything but its own SQL (HTTP, TON, Fragment, Redis and sleeps all run
 *   outside), and Prisma's own transaction timers (at most 15 s) fire long before.
 * - No `statement_timeout`: reconcilers, price sync and TON scans may legitimately run long
 *   statements. The boot check (PrismaService) also demands it stays 0.
 *
 * The worker CLIs that open a client (fragment-session-import, ton-selftest) use the same limit:
 * neither holds a transaction across a prompt or a network wait.
 */
export const WORKER_SESSION_TIMEOUTS = {
  idleInTransactionSessionTimeoutMs: 120_000,
} as const satisfies SessionTimeouts;
