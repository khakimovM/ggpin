import { createPrismaClient } from '@repo/db';
import { buildE2eEnv } from '../../../../config/__tests__/e2e-env';
import type { Db } from '../../../../infra/prisma/db';
import { GAME_PRODUCTS } from '../games-catalog';
import { GamesFormService } from '../games-form.service';
import { GamesImportRepository, type GamesAudit } from '../games-import.repository';
import { GamesImportService } from '../games-import.service';

// `catalog-games --sync-form` on the real `_test` database: the id form of a switched-off game and
// nothing else.

const db = createPrismaClient(buildE2eEnv().DATABASE_URL);
const repository = new GamesImportRepository(db);
const forms = new GamesFormService(repository);
const SLUGS = GAME_PRODUCTS.map(({ slug }) => slug);
const WHO = {
  reason: 'id form of D-108, e2e test',
  actor: { operator: 'e2e-owner', ip: '203.0.113.9', osUser: null },
};
const OLD_FORM = [
  { key: 'playerId', type: 'digits', label: 'fields.playerId', min: 5, max: 6 },
] as const;

async function removeGames(): Promise<void> {
  const ours = { product: { slug: { in: SLUGS } } };
  await db.sku.deleteMany({ where: ours });
  await db.productRoute.deleteMany({ where: ours });
  await db.product.deleteMany({ where: { slug: { in: SLUGS } } });
  await db.category.deleteMany({ where: { slug: 'games', products: { none: {} } } });
}

const productsNow = () =>
  db.product.findMany({
    where: { slug: { in: SLUGS } },
    include: { routes: true, skus: { orderBy: { sort: 'asc' } } },
    orderBy: { sort: 'asc' },
  });
const store = (slug: string, data: { inputSchema?: object; isActive?: boolean }) =>
  db.product.update({ where: { slug }, data });
const changesOf = (plan: Awaited<ReturnType<typeof forms.plan>>) =>
  plan.flatMap(({ game, outcome }) => (outcome === 'SAME' ? [] : [[game.slug, outcome]]));

beforeEach(async () => {
  await removeGames();
  await new GamesImportService(repository).apply({ markupBps: 1_000, simRoute: false }, WHO);
});
afterAll(async () => {
  await removeGames();
  await db.$disconnect();
});

describe('catalog-games --sync-form on a real database', () => {
  it('right after the import there is nothing to change', async () => {
    const before = [await productsNow(), await db.auditLog.count()];
    expect(changesOf(await forms.apply(WHO))).toEqual([]);
    expect([await productsNow(), await db.auditLog.count()]).toEqual(before);
  });

  it('changes the form of a switched-off game only, with before and after in the audit', async () => {
    const original = await productsNow();
    const { id } = await store('blood-strike', { inputSchema: OLD_FORM });
    const audits = await db.auditLog.count();

    expect(changesOf(await forms.plan())).toEqual([['blood-strike', 'SYNC']]);
    expect(await db.auditLog.count()).toBe(audits);
    expect((await db.product.findUnique({ where: { id } }))?.inputSchema).toEqual(OLD_FORM);

    await forms.apply(WHO);
    const strip = (rows: typeof original) => rows.map((row) => ({ ...row, updatedAt: null }));
    expect(strip(await productsNow())).toEqual(strip(original));
    const form = GAME_PRODUCTS.find(({ slug }) => slug === 'blood-strike')?.inputSchema;
    const rows = await db.auditLog.findMany({
      where: { targetId: id, action: 'PRODUCT_UPDATE' },
    });
    expect(rows).toEqual([
      expect.objectContaining({
        actorType: 'CLI',
        targetType: 'Product',
        reason: WHO.reason,
        ip: '203.0.113.9',
        before: { inputSchema: OLD_FORM },
        after: { operator: 'e2e-owner', osUser: null, inputSchema: form },
      }),
    ]);

    expect(changesOf(await forms.apply(WHO))).toEqual([]);
    expect(await db.auditLog.count()).toBe(audits + 1);
  });

  it('leaves a game on sale, a form with other fields and a missing game alone', async () => {
    await store('blood-strike', { inputSchema: OLD_FORM, isActive: true });
    await store('mobile-legends', { inputSchema: OLD_FORM }); // no `zone`
    await store('free-fire', { inputSchema: [{ key: 'playerId', type: 'other' }] });
    await db.sku.deleteMany({ where: { product: { slug: 'delta-force' } } });
    await db.productRoute.deleteMany({ where: { product: { slug: 'delta-force' } } });
    await db.product.delete({ where: { slug: 'delta-force' } });
    const before = [await productsNow(), await db.auditLog.count()];

    expect(changesOf(await forms.apply(WHO))).toEqual([
      ['mobile-legends', 'OTHER_FIELDS'],
      ['free-fire', 'OTHER_FIELDS'],
      ['blood-strike', 'ACTIVE'],
      ['delta-force', 'MISSING'],
    ]);
    expect([await productsNow(), await db.auditLog.count()]).toEqual(before);
  });

  it('a game switched on by a transaction in flight is seen as on sale', async () => {
    await store('blood-strike', { inputSchema: OLD_FORM });
    let sync: ReturnType<typeof forms.apply> | undefined;
    await db.$transaction(async (tx) => {
      await tx.product.update({ where: { slug: 'blood-strike' }, data: { isActive: true } });
      sync = forms.apply(WHO);
      // Commit only when the sync really waits for this row.
      for (let i = 0; i < 100; i += 1) {
        const waiting = await db.$queryRaw<unknown[]>`
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (waiting.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('the sync never waited for the row');
    });
    if (sync === undefined) throw new Error('not started');
    expect(changesOf(await sync)).toEqual([['blood-strike', 'ACTIVE']]);
    const row = await db.product.findUnique({ where: { slug: 'blood-strike' } });
    expect(row?.inputSchema).toEqual(OLD_FORM);
  });

  it('an error half-way, or a bad reason, changes no form', async () => {
    for (const slug of ['blood-strike', 'arena-breakout']) {
      await store(slug, { inputSchema: OLD_FORM });
    }
    const before = [await productsNow(), await db.auditLog.count()];
    let audits = 0;
    class FailsAtSecond extends GamesImportRepository {
      override async createAudit(tx: Db, audit: GamesAudit) {
        audits += 1;
        if (audits === 2) throw new Error('second form');
        await super.createAudit(tx, audit);
      }
    }
    const failing = new GamesFormService(new FailsAtSecond(db));
    await expect(failing.apply(WHO)).rejects.toThrow('second form');
    await expect(forms.apply({ ...WHO, reason: 'short' })).rejects.toThrow();
    expect([await productsNow(), await db.auditLog.count()]).toEqual(before);
  });
});
