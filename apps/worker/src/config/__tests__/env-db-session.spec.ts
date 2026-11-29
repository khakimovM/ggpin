import { randomBytes } from 'node:crypto';
import { EnvValidationError, loadEnv } from '../env';
import { loadFragmentImportEnv } from '../fragment-import-env';
import { TEST_ENV_SOURCE } from './test-env';

// 9B-M SA F1 / item 11: a session parameter in DATABASE_URL would override the worker's idle limit
// (pg merges URL parameters over the client's config). Refused by the worker's env and by the
// fragment:session-import CLI's env, in every environment.

const BASE = 'postgresql://user:password@host:5433/ggpin_test';
const QUERIES = [
  '?options=-c%20idle_in_transaction_session_timeout%3D0',
  '?statement_timeout=60000',
  '?Idle_In_Transaction_Session_Timeout=0',
];

function problemsOf(load: () => unknown): readonly string[] {
  try {
    load();
  } catch (error) {
    if (error instanceof EnvValidationError) return error.problems;
    throw error;
  }
  return [];
}

describe('worker env: DATABASE_URL session parameters', () => {
  it.each(QUERIES)('loadEnv refuses %s', (query) => {
    const problems = problemsOf(() =>
      loadEnv({ ...TEST_ENV_SOURCE, DATABASE_URL: `${BASE}${query}` }),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^DATABASE_URL: must not carry the session parameter/);
    expect(problems.join('\n')).not.toContain('password');
  });

  it.each(QUERIES)('fragment:session-import refuses %s', (query) => {
    const source: NodeJS.ProcessEnv = {
      DATABASE_URL: `${BASE}${query}`,
      FRAGMENT_SESSION_ENC_KEY: randomBytes(32).toString('base64'),
    };
    const problems = problemsOf(() => loadFragmentImportEnv(source));
    expect(problems).toEqual([expect.stringMatching(/^DATABASE_URL: must not carry/)]);
  });

  it('accepts a plain URL', () => {
    expect(problemsOf(() => loadEnv({ ...TEST_ENV_SOURCE, DATABASE_URL: BASE }))).toEqual([]);
  });
});
