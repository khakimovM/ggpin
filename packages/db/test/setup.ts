import { readFileSync } from 'node:fs';
import { afterAll, beforeEach } from 'vitest';
import { requireTestDatabaseUrl } from './db-guard';
import { db, disconnect } from './client';

// Re-checked per file: a test file must never run if the URL changed since global setup.
requireTestDatabaseUrl(process.env['DATABASE_URL']);

// TRUNCATE (never DROP) keeps the migrated schema and resets state between tests.
async function truncateAll(): Promise<void> {
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const list = tables.map((t) => `"${t.tablename}"`).join(', ');
  await db.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

beforeEach(truncateAll);

// The promo Setting rows the migration p10_promo_checks writes (its marked block, run again): a
// suite that runs after this file on the same database delivers orders with the D-72 rates, as a
// freshly migrated database would, instead of hitting SETTINGS_INVALID (phase 10 S3).
function promoSettingsBlock(): string {
  const sql = readFileSync(
    new URL('../prisma/migrations/20261127100100_p10_promo_checks/migration.sql', import.meta.url),
    'utf8',
  );
  const begin = '-- BEGIN promo settings';
  const from = sql.indexOf(begin);
  const to = sql.indexOf('-- END promo settings', from);
  if (from < 0 || to < 0) throw new Error('promo settings markers not found in p10_promo_checks');
  return sql.slice(from + begin.length, to);
}

// Also after the file: the e2e suites of the api, the worker and the flow run next on the same
// database and treat any live TopupCard they did not create as foreign (a card left by the last
// test here failed them).
afterAll(async () => {
  try {
    await truncateAll();
    await db.$executeRawUnsafe(promoSettingsBlock());
  } finally {
    await disconnect();
  }
});
