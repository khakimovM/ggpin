import { z } from 'zod';
import { databaseUrlProblems } from './db-url-env';

/**
 * The whole environment of the `catalog-games` CLI. Not the API's env: in production the API's role
 * may not insert a product (deploy/postgres/grants.sql), so the command runs with migrate.env, which
 * holds the table owner's DATABASE_URL and nothing else (docs/03 «Seed»).
 */
export interface CatalogGamesEnv {
  readonly databaseUrl: string;
  readonly production: boolean;
}

const EnvSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  NODE_ENV: z.string().optional(),
});

/** Throws with the variable's name only, never its value (a password is in the URL). */
export function catalogGamesEnv(source: NodeJS.ProcessEnv = process.env): CatalogGamesEnv {
  const env = EnvSchema.safeParse(source);
  if (!env.success) throw new Error('DATABASE_URL is missing or is not a PostgreSQL URL');
  const [problem] = databaseUrlProblems(source);
  if (problem !== undefined) throw new Error(problem);
  return {
    databaseUrl: env.data.DATABASE_URL,
    production: env.data.NODE_ENV === 'production',
  };
}
