import { describe, expect, it } from 'vitest';
import { sessionStartupOptions } from './session-options';

// 9-B M-1 (D-70 Q4): the startup options string. The live SHOW checks are in the API and worker e2e.
describe('sessionStartupOptions', () => {
  it('pins only TimeZone=UTC when no limit is asked (the worker)', () => {
    expect(sessionStartupOptions()).toBe('-c TimeZone=UTC');
    expect(sessionStartupOptions({})).toBe('-c TimeZone=UTC');
  });

  it('appends both limits in milliseconds after the TimeZone pin', () => {
    expect(
      sessionStartupOptions({
        statementTimeoutMs: 20_000,
        idleInTransactionSessionTimeoutMs: 30_000,
      }),
    ).toBe(
      '-c TimeZone=UTC -c statement_timeout=20000 -c idle_in_transaction_session_timeout=30000',
    );
  });

  it('appends one limit alone', () => {
    expect(sessionStartupOptions({ statementTimeoutMs: 300 })).toBe(
      '-c TimeZone=UTC -c statement_timeout=300',
    );
  });

  it('appends the idle limit alone (the worker: no statement_timeout)', () => {
    expect(sessionStartupOptions({ idleInTransactionSessionTimeoutMs: 120_000 })).toBe(
      '-c TimeZone=UTC -c idle_in_transaction_session_timeout=120000',
    );
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
    'refuses %s ms (0 would mean "no limit", the opposite of the ask)',
    (ms) => {
      expect(() => sessionStartupOptions({ statementTimeoutMs: ms })).toThrow(RangeError);
      expect(() => sessionStartupOptions({ idleInTransactionSessionTimeoutMs: ms })).toThrow(
        RangeError,
      );
    },
  );
});
