import { LAST_OK_FUTURE_TOLERANCE_MS, sessionReadiness } from '../fragment-readiness';

// Whether the real Fragment adapter may use the session (phase 5 S8 gate, S7 N9: fail-closed
// before paying).

const NOW = 1_900_000_000_000;
const MAX_AGE = 3_600_000;

function row(lastOkAgoMs: number | null, lastError: string | null = null, status = 'ACTIVE') {
  return {
    status: status === 'ACTIVE' ? ('ACTIVE' as const) : ('DEAD' as const),
    lastOkAt: lastOkAgoMs === null ? null : new Date(NOW - lastOkAgoMs),
    lastError,
  };
}

describe('sessionReadiness', () => {
  it.each([
    ['no row', null, 'NO_SESSION'],
    ['a DEAD row', row(1_000, null, 'DEAD'), 'NO_SESSION'],
    ['imported, never probed (N9)', row(null), 'NEVER_CHECKED'],
    ['the last look failed', row(1_000, 'TIMEOUT'), 'FAILING'],
    ['the last OK is older than the window', row(MAX_AGE + 1), 'STALE_CHECK'],
    ['the last OK exactly at the window', row(MAX_AGE), 'READY'],
    ['a fresh OK', row(1_000), 'READY'],
    ['an OK a little ahead (replica skew)', row(-LAST_OK_FUTURE_TOLERANCE_MS), 'READY'],
    ['an OK far in the future', row(-LAST_OK_FUTURE_TOLERANCE_MS - 1), 'CLOCK'],
  ] as const)('%s -> %s', (_, session, expected) => {
    expect(sessionReadiness(session, NOW, MAX_AGE)).toBe(expected);
  });
});
