import { databaseUrlSessionProblem } from '@repo/db';

/**
 * 9B-M SA F1: a session parameter in DATABASE_URL (`?options=`, `?statement_timeout=`, …) would
 * override the API's session limits, because pg merges URL params over the client config. Checked
 * in every environment, not only production (moved out of env.ts, 9B-M round 3 CR #7).
 */
export function databaseUrlProblems(env: Readonly<Record<string, string | undefined>>): string[] {
  const problem = databaseUrlSessionProblem('DATABASE_URL', env.DATABASE_URL);
  return problem === null ? [] : [problem];
}
