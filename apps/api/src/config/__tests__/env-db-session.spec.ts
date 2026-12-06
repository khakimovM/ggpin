import { EnvValidationError, loadEnv } from '../env';
import { TEST_ENV_SOURCE } from './test-env';

// 9B-M SA F1 / CR #3: pg merges URL query parameters over the client's config, so a session
// parameter in DATABASE_URL would silently drop the API's statement / idle limits. Refused in every
// environment, before anything connects; the production boot also reads the live values back.

const BASE = 'postgresql://user:password@host:5433/ggpin_test';

function problemsOf(databaseUrl: string): readonly string[] {
  try {
    loadEnv({ ...TEST_ENV_SOURCE, DATABASE_URL: databaseUrl });
  } catch (error) {
    if (error instanceof EnvValidationError) return error.problems;
    throw error;
  }
  return [];
}

describe('loadEnv: DATABASE_URL session parameters', () => {
  it.each([
    '?options=-c%20statement_timeout%3D0',
    '?statement_timeout=0',
    '?idle_in_transaction_session_timeout=0',
    '?sslmode=disable&OPTIONS=-c%20TimeZone%3DAsia%2FTashkent',
  ])('refuses %s, naming the variable and never the URL', (query) => {
    const problems = problemsOf(`${BASE}${query}`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^DATABASE_URL: must not carry the session parameter/);
    expect(problems.join('\n')).not.toContain('password');
  });

  it('accepts other URL parameters', () => {
    expect(problemsOf(`${BASE}?sslmode=disable&application_name=api`)).toEqual([]);
  });
});
