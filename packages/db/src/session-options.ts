/**
 * Per-session server limits a caller may ask `createPrismaClient` to pin (9-B M-1, D-70 Q4). Both
 * are optional and independent: the API pins both, the worker only the idle one (its reconcilers
 * and price sync may run long statements), tests and the seed pass nothing.
 */
export interface SessionTimeouts {
  /** `statement_timeout`: PostgreSQL cancels any one statement running longer (SQLSTATE 57014). */
  readonly statementTimeoutMs?: number;
  /**
   * `idle_in_transaction_session_timeout`: PostgreSQL ends a session that sits inside an open
   * transaction with no statement for this long, so a stuck Node process cannot hold row locks.
   */
  readonly idleInTransactionSessionTimeoutMs?: number;
}

// Below 2^31 ms: PostgreSQL stores both settings as int (milliseconds).
const MAX_TIMEOUT_MS = 2_147_483_647;

function setting(name: string, ms: number | undefined): string[] {
  if (ms === undefined) return [];
  // A typed number, never caller text: nothing but digits can reach the startup options string.
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > MAX_TIMEOUT_MS) {
    throw new RangeError(`${name} must be a positive integer of milliseconds`);
  }
  return [`-c ${name}=${String(ms)}`];
}

/**
 * The libpq `options` startup string of every session: always `TimeZone=UTC` (audit L1), then the
 * requested limits. A startup parameter beats the role's and the database's own settings, the same
 * way the TimeZone pin does.
 */
export function sessionStartupOptions(timeouts: SessionTimeouts = {}): string {
  return [
    '-c TimeZone=UTC',
    ...setting('statement_timeout', timeouts.statementTimeoutMs),
    ...setting('idle_in_transaction_session_timeout', timeouts.idleInTransactionSessionTimeoutMs),
  ].join(' ');
}
