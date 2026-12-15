import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AdminE2e } from './admin-e2e.api';

// The migration's two default store banners (packages/db migration `banner`): a suite that empties
// the Banner table puts them back at the end, so the shared *_test database looks freshly migrated
// to the suites that run after it. The INSERT is read from the migration itself (ON CONFLICT DO
// NOTHING), never copied.

const MIGRATION = join(
  __dirname,
  '../../../../../../packages/db/prisma/migrations/20261214100000_banner/migration.sql',
);

export async function restoreDefaultBanners(db: ReturnType<AdminE2e['db']>): Promise<void> {
  const sql = readFileSync(MIGRATION, 'utf8');
  const from = sql.indexOf('INSERT INTO "Banner"');
  if (from < 0) throw new Error('banner seed not found in the migration');
  await db.$executeRawUnsafe(sql.slice(from));
}
