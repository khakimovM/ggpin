import { beforeEach, describe, expect, it } from 'vitest';
import { db } from './client';
import { createAdmin } from './order-admins';

// Migration 14 under a NON-owner role with exactly the api's AdminSession grants (grants.sql:
// SELECT, INSERT, UPDATE of lastUsedAt / revokedAt / updatedAt), so the guards are proven where
// they matter: for the role a compromised api process would hold (SA L-2 / CR #3). The role is
// created inside the test's transaction and every transaction rolls back, so nothing outlives a
// test (CREATE ROLE is transactional). The full production grants.sql with the real ggpin_api is
// checked by the deploy's verify-roles run, not here.

const ROLLBACK = 'rollback-on-purpose';
let adminId = '';
let seq = 0;

beforeEach(async () => {
  adminId = (await createAdmin('OWNER')).id;
});

/** `sql` as a fresh role with the api's grants, after `setup` ran as the owner; always rolled back. */
async function asApi(sql: string, setup: readonly string[] = []): Promise<unknown> {
  const role = `ggpin_e2e_api_${process.pid}_${++seq}`;
  const outcome = await db
    .$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE ROLE ${role} NOLOGIN`);
      await tx.$executeRawUnsafe(
        `GRANT SELECT, INSERT, UPDATE ("lastUsedAt", "revokedAt", "updatedAt") ON "AdminSession" TO ${role}`,
      );
      for (const statement of setup) await tx.$executeRawUnsafe(statement);
      await tx.$executeRawUnsafe(`SET LOCAL ROLE ${role}`);
      const error: unknown = await tx.$executeRawUnsafe(sql).then(
        () => undefined,
        (e: unknown) => e,
      );
      throw error instanceof Error ? error : new Error(ROLLBACK);
    })
    .then(
      () => new Error('the transaction committed'),
      (e: unknown) => e,
    );
  return outcome instanceof Error && outcome.message === ROLLBACK ? undefined : outcome;
}

const insert = (values: { created: string; used: string; expires: string; revoked?: string }) =>
  `INSERT INTO "AdminSession" ("id", "adminId", "tokenHash", "createdAt", "lastUsedAt", "expiresAt", "revokedAt", "updatedAt")
   VALUES ('as-${++seq}', '${adminId}', 'th-${seq}', ${values.created}, ${values.used}, ${values.expires}, ${values.revoked ?? 'NULL'}, now())`;

const NOW = "timezone('UTC', now())";
const at = (offset: string) => `${NOW} + interval '${offset}'`;
const SEED = () =>
  `INSERT INTO "AdminSession" ("id", "adminId", "tokenHash", "createdAt", "lastUsedAt", "expiresAt", "updatedAt")
   VALUES ('as-seed', '${adminId}', 'th-seed', ${NOW}, ${at('1 minute')}, ${at('8 hours')}, now())`;

const expectCode = (error: unknown, code: string) => {
  expect(error, `must fail with ${code}`).toBeInstanceOf(Error);
  expect(String(error)).toContain(code);
};

describe('AdminSession guards under the api role', () => {
  it('the login insert and touch / revoke pass', async () => {
    expect(
      await asApi(insert({ created: NOW, used: NOW, expires: at('8 hours') })),
    ).toBeUndefined();
    const touch = `UPDATE "AdminSession" SET "lastUsedAt" = ${at('2 minutes')} WHERE "id" = 'as-seed'`;
    expect(await asApi(touch, [SEED()])).toBeUndefined();
    const revoke = `UPDATE "AdminSession" SET "revokedAt" = ${NOW} WHERE "id" = 'as-seed'`;
    expect(await asApi(revoke, [SEED()])).toBeUndefined();
  });

  it('insert: born revoked, createdAt past the 10-minute window -> GG001; lastUsedAt > expiresAt -> 23514', async () => {
    expectCode(
      await asApi(insert({ created: NOW, used: NOW, expires: at('1 hour'), revoked: NOW })),
      'GG001',
    );
    const planted = at('1 hour');
    expectCode(
      await asApi(
        insert({ created: planted, used: planted, expires: `${planted} + interval '8 hours'` }),
      ),
      'GG001',
    );
    expectCode(
      await asApi(insert({ created: NOW, used: at('2 hours'), expires: at('1 hour') })),
      '23514',
    );
  });

  it('update: lastUsedAt back, un-revoke -> GG001; a column without a grant -> 42501', async () => {
    const back = `UPDATE "AdminSession" SET "lastUsedAt" = ${NOW} WHERE "id" = 'as-seed'`;
    expectCode(await asApi(back, [SEED()]), 'GG001');
    const revoked = `UPDATE "AdminSession" SET "revokedAt" = ${NOW} WHERE "id" = 'as-seed'`;
    const unrevoke = `UPDATE "AdminSession" SET "revokedAt" = NULL WHERE "id" = 'as-seed'`;
    expectCode(await asApi(unrevoke, [SEED(), revoked]), 'GG001');
    const stretch = `UPDATE "AdminSession" SET "expiresAt" = ${at('9 hours')} WHERE "id" = 'as-seed'`;
    expectCode(await asApi(stretch, [SEED()]), '42501');
  });
});
