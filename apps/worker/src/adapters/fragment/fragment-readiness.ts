import type { SessionRow } from './fragment-session.repository';

// Whether the Fragment session may be used by the REAL adapter (phase 5 S8 gate, S7 re-review N9:
// "fail-closed before paying"). The worker's FragmentHealth.read() says `ok` for any ACTIVE row,
// including one imported a second ago and never looked at (S7 m2, still right for the dry run and
// the API view). Value must not leave on such a session: the real adapter wants a session the
// keep-alive has SEEN logged in, recently, with no failure since.
//
// | ACTIVE row | lastOkAt              | lastError | readiness                                  |
// | none       | -                     | -         | NO_SESSION                                 |
// | yes        | null                  | -         | NEVER_CHECKED (imported, not yet probed)   |
// | yes        | set                   | set       | FAILING (the last keep-alive look failed)  |
// | yes        | older than maxOkAgeMs | null      | STALE_CHECK (the keep-alive stopped?)      |
// | yes        | ahead of our clock    | null      | CLOCK (more than LAST_OK_FUTURE_TOLERANCE) |
// | yes        | fresh                 | null      | READY                                      |
//
// The first OK of a new import comes with the keep-alive's next tick (≤ FRAGMENT_KEEPALIVE_EVERY_MS);
// until then Stars/Premium are HELD NO_ADAPTER (released by the reconciler) and checks answer 503.
// Probing the new jar in the import CLI itself (S7 audit I-1) would shorten that: it needs the
// recorded login markers (L-3), so it comes with phase 2 of S8.

export type SessionReadiness =
  'READY' | 'NO_SESSION' | 'NEVER_CHECKED' | 'FAILING' | 'STALE_CHECK' | 'CLOCK';

/**
 * How far a `lastOkAt` may lie in this worker's future before it is distrusted: it is stamped by
 * a worker clock (the keep-alive's tick), so only replica skew is expected.
 */
export const LAST_OK_FUTURE_TOLERANCE_MS = 60_000;

export function sessionReadiness(
  row: Pick<SessionRow, 'status' | 'lastOkAt' | 'lastError'> | null,
  nowMs: number,
  maxOkAgeMs: number,
): SessionReadiness {
  if (row === null || row.status !== 'ACTIVE') return 'NO_SESSION';
  if (row.lastOkAt === null) return 'NEVER_CHECKED';
  if (row.lastError !== null) return 'FAILING';
  const age = nowMs - row.lastOkAt.getTime();
  if (age < -LAST_OK_FUTURE_TOLERANCE_MS) return 'CLOCK';
  if (age > maxOkAgeMs) return 'STALE_CHECK';
  return 'READY';
}
