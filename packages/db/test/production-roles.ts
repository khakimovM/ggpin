import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Prisma } from '../src/index';
import { db } from './client';

// The PRODUCTION privileges inside one test transaction (review B1 / M1, owner 2026-12-04; moved
// here from restore-roles.e2e.test.ts when the phase 10 role tests joined it). Every GRANT and every
// row-level policy of deploy/postgres/grants.sql is applied to three fresh roles standing for
// ggpin_api, ggpin_fulfillment and ggpin_bankfeed (CREATE ROLE, GRANT, ENABLE ROW LEVEL SECURITY and
// CREATE POLICY are transactional), then `SET LOCAL ROLE` runs the work as one of them,
// `SET CONSTRAINTS ALL IMMEDIATE` fires the commit-time checks, and the transaction always rolls back.

export type Tx = Prisma.TransactionClient;
const GRANTS = readFileSync(
  fileURLToPath(new URL('../../../deploy/postgres/grants.sql', import.meta.url)),
  'utf8',
);
const ROLLBACK = 'rollback-on-purpose';
const RUNTIME = ['api', 'fulfillment', 'bankfeed'] as const;
export type Runtime = (typeof RUNTIME)[number];
let seq = 0;

/** grants.sql's GRANT and CREATE POLICY statements, for these role names. */
export function productionPrivileges(roles: Record<Runtime, string>, suffix: string): string[] {
  const rename = (sql: string) =>
    RUNTIME.reduce((text, r) => text.replace(new RegExp(`\\bggpin_${r}\\b`, 'g'), roles[r]), sql);
  const grants = [...GRANTS.matchAll(/^GRANT [\s\S]*?;/gm)].map((m) => rename(m[0]));
  const policies = [...GRANTS.matchAll(/^CREATE POLICY (\w+) ([\s\S]*?);/gm)].map((m) =>
    rename(`CREATE POLICY ${m[1] ?? ''}_${suffix} ${m[2] ?? ''};`),
  );
  const rls = [...GRANTS.matchAll(/^ALTER TABLE "\w+" ENABLE ROW LEVEL SECURITY;/gm)].map(
    (m) => m[0],
  );
  return [...grants, ...rls, ...policies];
}

/**
 * `work` as the production `role`; the error it ended with (commit-time checks included), or
 * undefined. `keep` drops statements of grants.sql: the state between a migration and grants.sql.
 */
export async function asRole(
  role: Runtime,
  work: (tx: Tx) => Promise<unknown>,
  keep: (statement: string) => boolean = () => true,
): Promise<unknown> {
  const tag = `${String(process.pid)}_${String(++seq)}`;
  const roles = {
    api: `ggpin_e2e_api_${tag}`,
    fulfillment: `ggpin_e2e_ful_${tag}`,
    bankfeed: `ggpin_e2e_bf_${tag}`,
  };
  const outcome = await db
    .$transaction(
      async (tx) => {
        for (const name of Object.values(roles))
          await tx.$executeRawUnsafe(`CREATE ROLE ${name} NOLOGIN`);
        for (const statement of productionPrivileges(roles, tag).filter(keep))
          await tx.$executeRawUnsafe(statement);
        await tx.$executeRawUnsafe(`SET LOCAL ROLE ${roles[role]}`);
        const error: unknown = await work(tx)
          .then(() => tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE'))
          .then(
            () => undefined,
            (e: unknown) => e,
          );
        throw error instanceof Error ? error : new Error(ROLLBACK);
      },
      { timeout: 30_000 },
    )
    .then(
      () => new Error('the transaction committed'),
      (e: unknown) => e,
    );
  return outcome instanceof Error && outcome.message === ROLLBACK ? undefined : outcome;
}

export const failure = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
