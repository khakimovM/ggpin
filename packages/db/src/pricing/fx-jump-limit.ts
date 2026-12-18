import type { Tx } from '../ledger/ledger.js';

/**
 * The stored jump limit in force: the newest FxJumpLimit row, or null when the owner never set one
 * (the default applies). The database stamps the rows in writing order (trigger FxJumpLimit_stamp),
 * so the newest is the last written. The value is returned as read: the caller checks it.
 */
export function latestFxJumpLimit(
  db: Tx,
): Promise<{ readonly maxJumpBps: number; readonly createdAt: Date } | null> {
  return db.fxJumpLimit.findFirst({
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { maxJumpBps: true, createdAt: true },
  });
}
