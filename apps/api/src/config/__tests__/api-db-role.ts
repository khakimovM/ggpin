import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../../infra/prisma/db';

// The production privileges of `ggpin_api` for an api e2e test (the api half of
// packages/db/test/production-roles.ts): every GRANT, row-level policy and ENABLE ROW LEVEL SECURITY
// of deploy/postgres/grants.sql that names it, applied to a fresh role. CREATE ROLE, GRANT and the
// policies are transactional, so a transaction that rolls back leaves nothing behind. The e2e
// database role owns the tables: without this a missing GRANT is invisible to every other suite.

const GRANTS = readFileSync(
  join(__dirname, '../../../../../deploy/postgres/grants.sql'),
  'utf8',
).replace(/^\s*--.*$/gm, '');

/** The statements of grants.sql that give `ggpin_api` something, for `role` and nobody else. */
function apiPrivileges(role: string): string[] {
  const rls = GRANTS.match(/^ALTER TABLE "\w+" ENABLE ROW LEVEL SECURITY;/gm) ?? [];
  const named = [...GRANTS.matchAll(/^(?:GRANT|CREATE POLICY) [\s\S]*?;/gm)]
    .map(([statement]) => statement)
    .filter((statement) => /\bggpin_api\b/.test(statement))
    .map((statement) =>
      statement
        .replace(/,\s*ggpin_(?:fulfillment|bankfeed)\b/g, '')
        .replace(/\bggpin_api\b/g, role)
        .replace(/^CREATE POLICY (\w+)/, `CREATE POLICY $1_${role}`),
    );
  const foreign = named.find((statement) => /\bggpin_(?!e2e_)\w+/.test(statement));
  if (foreign !== undefined) throw new Error(`grants.sql names another role first: ${foreign}`);
  if (named.length < 10 || rls.length === 0) throw new Error('grants.sql was not read correctly');
  return [...named, ...rls];
}

let seq = 0;

/** From here to the end of the transaction every statement runs with the rights of ggpin_api. */
export async function becomeApiRole(tx: Db): Promise<void> {
  const role = `ggpin_e2e_api_${process.pid}_${++seq}`;
  await tx.$executeRawUnsafe(`CREATE ROLE ${role} NOLOGIN`);
  for (const statement of apiPrivileges(role)) await tx.$executeRawUnsafe(statement);
  await tx.$executeRawUnsafe(`SET LOCAL ROLE ${role}`);
}
