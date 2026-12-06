import { describe, expect, it } from 'vitest';
import type { Tx } from './ledger/ledger.js';
import {
  DatabaseSessionTimeoutError,
  assertSessionTimeouts,
  databaseUrlSessionProblem,
} from './session-timeouts-check.js';

// 9B-M SA F1 / CR #3. The live read against PostgreSQL is in the API and worker
// prisma-session-timeouts e2e specs.

const BASE = 'postgresql://u:p@localhost:5433/ggpin';

describe('databaseUrlSessionProblem', () => {
  it('accepts a plain URL and leaves an unparsable one to the schema', () => {
    expect(databaseUrlSessionProblem('DATABASE_URL', BASE)).toBeNull();
    expect(databaseUrlSessionProblem('DATABASE_URL', `${BASE}?sslmode=require`)).toBeNull();
    expect(databaseUrlSessionProblem('DATABASE_URL', 'not a url')).toBeNull();
  });

  it.each([
    '?options=-c%20statement_timeout%3D0',
    '?OPTIONS=x',
    '?opt%69ons=x',
    '?statement_timeout=0',
    '?idle_in_transaction_session_timeout=0',
    '?sslmode=require&Statement_Timeout=0',
  ])('refuses %s, naming the parameter, never the URL', (query) => {
    const problem = databaseUrlSessionProblem('DATABASE_URL', `${BASE}${query}`);
    expect(problem).toMatch(/^DATABASE_URL: must not carry the session parameter/);
    expect(problem).not.toContain('u:p@');
  });
});

function db(row: Record<string, string | null> | undefined): Tx {
  return { $queryRaw: () => Promise.resolve(row === undefined ? [] : [row]) } as unknown as Tx;
}

describe('assertSessionTimeouts', () => {
  const api = { statementTimeoutMs: 20_000, idleInTransactionSessionTimeoutMs: 30_000 };

  it('passes when the live values are the pinned ones', async () => {
    await expect(
      assertSessionTimeouts(db({ statementMs: '20000', idleMs: '30000' }), api),
    ).resolves.toBeUndefined();
  });

  it('an unpinned limit must be 0 (the worker: statement off, idle 120 s)', async () => {
    const worker = { idleInTransactionSessionTimeoutMs: 120_000 };
    await expect(
      assertSessionTimeouts(db({ statementMs: '0', idleMs: '120000' }), worker),
    ).resolves.toBeUndefined();
    await expect(
      assertSessionTimeouts(db({ statementMs: '60000', idleMs: '120000' }), worker),
    ).rejects.toThrow(/statement_timeout is 60000 ms, expected 0 ms/);
  });

  it.each([
    [{ statementMs: '0', idleMs: '30000' }, 'statement_timeout is 0 ms'],
    [{ statementMs: '20000', idleMs: '0' }, 'idle_in_transaction_session_timeout is 0 ms'],
    [{ statementMs: null, idleMs: null }, '(none)'],
  ])('refuses %j', async (row, message) => {
    const error: unknown = await assertSessionTimeouts(db(row), api).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DatabaseSessionTimeoutError);
    expect(String(error)).toContain(message);
  });

  it('refuses an empty answer', async () => {
    await expect(assertSessionTimeouts(db(undefined), api)).rejects.toBeInstanceOf(
      DatabaseSessionTimeoutError,
    );
  });
});
