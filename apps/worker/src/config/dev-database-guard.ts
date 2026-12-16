import { createPrismaClient, devToolDatabaseRefusal, readDatabaseIdentity } from '@repo/db';
import type { DatabaseIdentity } from '@repo/db';
import { describeErrorForLog } from '@repo/shared';
import type { Env } from './env';

// A worker started on a developer's machine must never run on the production database (through an
// SSH tunnel, or with a copied DATABASE_URL): it would take real orders with simulated adapters, or
// pay for them from a second process. The production side already refuses a dev database
// (PrismaService); this is the other half. Only NODE_ENV=development is checked: production has its
// own check, and `test` outside Jest is refused by loadProcessEnv. What Postgres itself reports
// decides (its name, the database-level `ggpin.env`), never the URL alone: an unmarked database,
// and one that cannot be asked, are refused.

type ReadIdentity = (databaseUrl: string) => Promise<DatabaseIdentity>;

async function readIdentityOnce(databaseUrl: string): Promise<DatabaseIdentity> {
  const client = createPrismaClient(databaseUrl);
  try {
    return await readDatabaseIdentity(client);
  } finally {
    await client.$disconnect();
  }
}

/**
 * Why a development worker must not use this Redis, or null: on the production one it would take jobs
 * of real orders, which its own database does not know. Nothing is asked of Redis: in production the
 * `default` user is off (deploy/env/redis-users.acl.example), so a URL that can log in there always
 * names an ACL user, and a local Redis has none. The URL is never echoed.
 */
export function devRedisProblem(env: Pick<Env, 'NODE_ENV' | 'REDIS_URL'>): string | null {
  if (env.NODE_ENV !== 'development') return null;
  const user = decodeURIComponent(new URL(env.REDIS_URL).username);
  return user === '' || user === 'default'
    ? null
    : 'REDIS_URL names a Redis user, as only the production Redis has them';
}

/** Why this worker must not start on its database, or null. The URL is never echoed. */
export async function devDatabaseProblem(
  env: Pick<Env, 'NODE_ENV' | 'DATABASE_URL'>,
  read: ReadIdentity = readIdentityOnce,
): Promise<string | null> {
  if (env.NODE_ENV !== 'development') return null;
  let identity: DatabaseIdentity;
  try {
    identity = await read(env.DATABASE_URL);
  } catch (error) {
    return `the database could not be checked: ${describeErrorForLog(error)}`;
  }
  const urlDatabase = decodeURIComponent(new URL(env.DATABASE_URL).pathname.replace(/^\//, ''));
  const refusal = devToolDatabaseRefusal(identity, urlDatabase);
  return refusal === null
    ? null
    : `${refusal} (a local database gets its dev mark from \`npm run db:seed\`)`;
}
