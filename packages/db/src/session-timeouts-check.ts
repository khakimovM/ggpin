import type { Tx } from './ledger/ledger.js';
import type { SessionTimeouts } from './session-options.js';

// 9B-M SA F1 / CR #3: pg merges the URL's query parameters OVER the client's own config
// (`Object.assign(config, parse(connectionString))`), so `?options=-c statement_timeout=0` or
// `?statement_timeout=0` would silently drop the limits `createPrismaClient` pins. Two guards:
// the config refuses those parameters before anything connects, and the production boot reads the
// live session values back (the TimeZone pin is checked the same way, `assertUtcTimeZone`).

/** URL query parameters pg turns into session settings: each one can override the pins. */
const SESSION_URL_PARAMS = ['options', 'statement_timeout', 'idle_in_transaction_session_timeout'];

/**
 * The config problem for a `DATABASE_URL` that carries session settings, or null. The message names
 * the parameter, never the URL (it holds the password). An unparsable URL is the schema's problem.
 */
export function databaseUrlSessionProblem(name: string, url: string | undefined): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url ?? '');
  } catch {
    return null;
  }
  const keys = [...parsed.searchParams.keys()].map((key) => key.toLowerCase());
  const found = SESSION_URL_PARAMS.filter((param) => keys.includes(param));
  if (found.length === 0) return null;
  return `${name}: must not carry the session parameter(s) ${found.join(', ')} (they would override the session limits and the TimeZone pin)`;
}

/** The live session limits differ from the ones this process pinned. */
export class DatabaseSessionTimeoutError extends Error {
  constructor(readonly mismatches: readonly string[]) {
    super(
      `the database session limits are not the pinned ones (${mismatches.join('; ')}): ` +
        'createPrismaClient pins them in the connection options; a URL parameter, PGOPTIONS, a ' +
        'proxy or a role setting must not override them.',
    );
    this.name = 'DatabaseSessionTimeoutError';
  }
}

interface SessionRow {
  readonly statementMs: string | null;
  readonly idleMs: string | null;
}

/**
 * Reads both limits of the current session (`pg_settings.setting` is in milliseconds for both) and
 * refuses any difference from `expected`. A limit the process does not pin must be 0 (off): the
 * worker's long reconcilers must not inherit a role or database `statement_timeout` either.
 */
export async function assertSessionTimeouts(db: Tx, expected: SessionTimeouts): Promise<void> {
  const rows = await db.$queryRaw<SessionRow[]>`
    SELECT
      (SELECT setting FROM pg_catalog.pg_settings WHERE name = 'statement_timeout') AS "statementMs",
      (SELECT setting FROM pg_catalog.pg_settings WHERE name = 'idle_in_transaction_session_timeout') AS "idleMs"`;
  const row = rows[0];
  const checks: [string, string | null | undefined, number | undefined][] = [
    ['statement_timeout', row?.statementMs, expected.statementTimeoutMs],
    [
      'idle_in_transaction_session_timeout',
      row?.idleMs,
      expected.idleInTransactionSessionTimeoutMs,
    ],
  ];
  const mismatches = checks
    .filter(([, live, want]) => live !== String(want ?? 0))
    .map(
      ([name, live, want]) => `${name} is ${live ?? '(none)'} ms, expected ${String(want ?? 0)} ms`,
    );
  if (mismatches.length > 0) throw new DatabaseSessionTimeoutError(mismatches);
}
