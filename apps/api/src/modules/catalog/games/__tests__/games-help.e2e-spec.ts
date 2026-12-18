import { createPrismaClient } from '@repo/db';
import { buildE2eEnv } from '../../../../config/__tests__/e2e-env';
import type { Db } from '../../../../infra/prisma/db';
import { GAME_PRODUCTS } from '../games-catalog';
import { GamesHelpService } from '../games-help.service';
import { GamesImportRepository, type GamesAudit } from '../games-import.repository';
import { GamesImportService } from '../games-import.service';

// `catalog-games --sync-help` on the real `_test` database: an empty help text gets the catalog's,
// a text of the owner's stays, and nothing else of a product changes.

const db = createPrismaClient(buildE2eEnv().DATABASE_URL);
const repository = new GamesImportRepository(db);
const helps = new GamesHelpService(repository);
const SLUGS = GAME_PRODUCTS.map(({ slug }) => slug);
const WHO = {
  reason: 'help texts of D-108, e2e test',
  actor: { operator: 'e2e-owner', ip: '203.0.113.9', osUser: null },
};
const EMPTY = { helpUz: null, helpRu: null };
const OWN = { helpUz: 'Egasining matni', helpRu: 'Текст владельца' };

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
const store = (slug: string, data: { helpUz?: string | null; helpRu?: string | null }) =>
  db.product.update({ where: { slug }, data });
const gameOf = (slug: string) => {
  const game = GAME_PRODUCTS.find((product) => product.slug === slug);
  if (game === undefined) throw new Error(`no game ${slug}`);
  return game;
};
const changesOf = (plan: Awaited<ReturnType<typeof helps.plan>>) =>
  plan.flatMap(({ game, outcome }) => (outcome === 'SAME' ? [] : [[game.slug, outcome]]));

beforeEach(async () => {
  await removeGames();
  await new GamesImportService(repository).apply({ markupBps: 1_000, simRoute: false }, WHO);
});
afterAll(async () => {
  await removeGames();
  await db.$disconnect();
});

describe('catalog-games --sync-help on a real database', () => {
  it('right after the import only the game with no checked text is listed, and nothing changes', async () => {
    const before = [await productsNow(), await db.auditLog.count()];
    expect(changesOf(await helps.apply(WHO))).toEqual([['standoff-2', 'NONE']]);
    expect([await productsNow(), await db.auditLog.count()]).toEqual(before);
  });

  it('fills an empty text, on sale or not, with before and after in the audit', async () => {
    const original = await productsNow();
    const { id } = await store('blood-strike', EMPTY);
    await db.product.update({ where: { slug: 'blood-strike' }, data: { isActive: true } });
    const audits = await db.auditLog.count();

    expect(changesOf(await helps.plan())).toEqual([
      ['standoff-2', 'NONE'],
      ['blood-strike', 'FILL'],
    ]);
    expect(await db.auditLog.count()).toBe(audits);

    await helps.apply(WHO);
    const strip = (rows: typeof original) =>
      rows.map((row) => ({ ...row, isActive: false, updatedAt: null }));
    expect(strip(await productsNow())).toEqual(strip(original));
    const { helpUz, helpRu } = gameOf('blood-strike');
    const rows = await db.auditLog.findMany({ where: { targetId: id, action: 'PRODUCT_UPDATE' } });
    expect(rows).toEqual([
      expect.objectContaining({
        actorType: 'CLI',
        targetType: 'Product',
        reason: WHO.reason,
        ip: '203.0.113.9',
        before: EMPTY,
        after: { operator: 'e2e-owner', osUser: null, helpUz, helpRu },
      }),
    ]);

    expect(changesOf(await helps.apply(WHO))).toEqual([['standoff-2', 'NONE']]);
    expect(await db.auditLog.count()).toBe(audits + 1);
  });

  it('never replaces a text of the owner, even one language of it, and skips a missing game', async () => {
    await store('blood-strike', OWN);
    await store('arena-breakout', { helpUz: OWN.helpUz, helpRu: null });
    await db.sku.deleteMany({ where: { product: { slug: 'delta-force' } } });
    await db.productRoute.deleteMany({ where: { product: { slug: 'delta-force' } } });
    await db.product.delete({ where: { slug: 'delta-force' } });
    const before = [await productsNow(), await db.auditLog.count()];

    expect(changesOf(await helps.apply(WHO))).toEqual([
      ['standoff-2', 'NONE'],
      ['blood-strike', 'KEPT'],
      ['arena-breakout', 'KEPT'],
      ['delta-force', 'MISSING'],
    ]);
    expect([await productsNow(), await db.auditLog.count()]).toEqual(before);
  });

  it('a text the panel saves while the sync waits is kept', async () => {
    await store('blood-strike', EMPTY);
    let sync: ReturnType<typeof helps.apply> | undefined;
    await db.$transaction(async (tx) => {
      await tx.product.update({ where: { slug: 'blood-strike' }, data: OWN });
      sync = helps.apply(WHO);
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
    expect(changesOf(await sync)).toContainEqual(['blood-strike', 'KEPT']);
    const row = await db.product.findUnique({ where: { slug: 'blood-strike' } });
    expect([row?.helpUz, row?.helpRu]).toEqual([OWN.helpUz, OWN.helpRu]);
  });

  it('an error half-way, or a bad reason, changes no text', async () => {
    for (const slug of ['blood-strike', 'arena-breakout']) await store(slug, EMPTY);
    const before = [await productsNow(), await db.auditLog.count()];
    let audits = 0;
    class FailsAtSecond extends GamesImportRepository {
      override async createAudit(tx: Db, audit: GamesAudit) {
        audits += 1;
        if (audits === 2) throw new Error('second text');
        await super.createAudit(tx, audit);
      }
    }
    const failing = new GamesHelpService(new FailsAtSecond(db));
    await expect(failing.apply(WHO)).rejects.toThrow('second text');
    await expect(helps.apply({ ...WHO, reason: 'short' })).rejects.toThrow();
    expect([await productsNow(), await db.auditLog.count()]).toEqual(before);
  });
});
