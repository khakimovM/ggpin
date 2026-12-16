import { randomBytes } from 'node:crypto';
import { createPrismaClient } from '@repo/db';
import { ProductInputSchema } from '@repo/shared';
import { buildE2eEnv } from '../../../../config/__tests__/e2e-env';
import type { Db } from '../../../../infra/prisma/db';
import type { PrismaService } from '../../../../infra/prisma/prisma.service';
import { CatalogRepository } from '../../catalog.repository';
import { GAME_PRODUCTS, packCode } from '../games-catalog';
import { GamesImportRepository, type NewGameProduct } from '../games-import.repository';
import { GamesImportService } from '../games-import.service';

// The import on the real `_test` database. Its products are never ordered, so they are removed before
// and after every test; their AuditLog rows stay (append-only).

const db = createPrismaClient(buildE2eEnv().DATABASE_URL);
const repository = new GamesImportRepository(db);
const service = new GamesImportService(repository);
const store = new CatalogRepository({ client: db } as PrismaService);

const SLUGS = GAME_PRODUCTS.map(({ slug }) => slug);
const CODES = GAME_PRODUCTS.flatMap(({ lists }) =>
  lists.flatMap((list) => list.packs.map((pack) => packCode(list, pack))),
);
const OPTIONS = { markupBps: 1_000, simRoute: false };
const WHO = {
  reason: 'games of D-108, e2e test',
  actor: { operator: 'e2e-owner', ip: '203.0.113.9', osUser: 'e2e-os-user' },
};
const tag = randomBytes(4).toString('hex');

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
    include: {
      category: true,
      routes: true,
      skus: { orderBy: { sort: 'asc' } },
    },
    orderBy: { sort: 'asc' },
  });

/** Every catalog row that is not one of the games, as it is stored. */
async function otherRows(): Promise<unknown> {
  const notOurs = { product: { slug: { notIn: SLUGS } } };
  const orderBy = { id: 'asc' } as const;
  return {
    categories: await db.category.findMany({ where: { slug: { not: 'games' } }, orderBy }),
    products: await db.product.findMany({ where: { slug: { notIn: SLUGS } }, orderBy }),
    routes: await db.productRoute.findMany({ where: notOurs, orderBy }),
    skus: await db.sku.findMany({ where: notOurs, orderBy }),
  };
}

let otherProductId = '';

beforeAll(async () => {
  const product = await db.product.create({
    data: {
      slug: `import-other-${tag}`,
      category: {
        create: { slug: `import-other-cat-${tag}`, nameUz: 'Boshqa', nameRu: 'Другое', sort: 1 },
      },
      nameUz: 'Boshqa',
      nameRu: 'Другое',
      imageUrl: '/assets/products/other.svg',
      deliveryType: 'TG_USERNAME',
      inputSchema: [{ key: 'username', type: 'tgUsername', label: 'fields.tgUsername' }],
      isActive: true,
      sort: 3,
      routes: { create: { adapter: 'FRAGMENT', priority: 1 } },
      skus: { create: { labelUz: '50', labelRu: '50', quantity: 50, markupBps: 1500 } },
    },
  });
  otherProductId = product.id;
});
beforeEach(removeGames);
afterAll(async () => {
  await removeGames();
  await db.sku.deleteMany({ where: { productId: otherProductId } });
  await db.productRoute.deleteMany({ where: { productId: otherProductId } });
  await db.product.deleteMany({ where: { id: otherProductId } });
  await db.category.deleteMany({ where: { slug: `import-other-cat-${tag}` } });
  await db.$disconnect();
});

describe('catalog-games on a real database', () => {
  it('the dry run says what it would add and writes nothing (PostgreSQL would refuse)', async () => {
    const audits = await db.auditLog.count();
    const plan = await service.plan();
    // The plan itself runs in that transaction: a write inside its own reads is refused too.
    class WritingReads extends GamesImportRepository {
      override async existingSlugs(tx: Db, slugs: readonly string[]) {
        await this.createCategory(tx, { slug: `ro-plan-${tag}`, nameUz: 'x', nameRu: 'x' });
        return super.existingSlugs(tx, slugs);
      }
    }
    await expect(new GamesImportService(new WritingReads(db)).plan()).rejects.toThrow(
      /read-only transaction/,
    );
    expect(plan.map(({ outcome }) => outcome)).toEqual(SLUGS.map(() => 'ADD'));
    expect(await productsNow()).toEqual([]);
    expect(await db.auditLog.count()).toBe(audits);
    await expect(
      repository.readOnly((tx) =>
        tx.category.create({ data: { slug: `ro-${tag}`, nameUz: 'x', nameRu: 'x' } }),
      ),
    ).rejects.toThrow(/read-only transaction/);
  });

  it('adds nine games switched off, after the existing products, one audit row each', async () => {
    const before = await otherRows();
    const last = (await db.product.aggregate({ _max: { sort: true } }))._max.sort ?? 0;
    await service.apply(OPTIONS, WHO);

    const rows = await productsNow();
    expect(rows.map(({ slug }) => slug)).toEqual(SLUGS);
    expect(rows.map(({ sort }) => sort)).toEqual(SLUGS.map((_, index) => last + 1 + index));
    expect(rows.flatMap(({ skus }) => skus.map(({ supplierSku }) => supplierSku))).toEqual(CODES);
    for (const row of rows) {
      expect(row).toMatchObject({ isActive: false, category: { slug: 'games' } });
      expect(row.skus.some(({ isActive }) => isActive)).toBe(false);
      expect(row.skus.every(({ fixedPriceTiyin }) => fixedPriceTiyin === null)).toBe(true);
      expect(row.routes.map((r) => [r.adapter, r.isEnabled])).toEqual([['BUYPIN', false]]);
      expect(ProductInputSchema.safeParse(row.inputSchema).success).toBe(true);
    }
    expect(await otherRows()).toEqual(before);

    const audits = await db.auditLog.findMany({
      where: { targetType: 'Product', targetId: { in: rows.map(({ id }) => id) } },
    });
    expect(audits).toHaveLength(SLUGS.length);
    for (const audit of audits) {
      expect(audit).toMatchObject({
        actorType: 'CLI',
        actorId: null,
        action: 'PRODUCT_CREATE',
        reason: WHO.reason,
        ip: '203.0.113.9',
        after: { operator: 'e2e-owner', osUser: 'e2e-os-user', isActive: false },
      });
    }
  });

  it('an error half-way leaves nothing: no product, no category, no audit row', async () => {
    const before = [await otherRows(), await db.auditLog.count()];
    let seen = 0;
    class FailsAtFifth extends GamesImportRepository {
      override async createProduct(tx: Db, rows: NewGameProduct) {
        seen = await tx.product.count({ where: { slug: { in: SLUGS } } });
        if (seen === 4) throw new Error('fifth product');
        return super.createProduct(tx, rows);
      }
    }
    const failing = new GamesImportService(new FailsAtFifth(db));
    await expect(failing.apply(OPTIONS, WHO)).rejects.toThrow('fifth product');
    expect(seen).toBe(4);
    expect(await productsNow()).toEqual([]);
    expect(await db.category.count({ where: { slug: 'games' } })).toBe(0);
    expect([await otherRows(), await db.auditLog.count()]).toEqual(before);
  });

  it('the store shows none of them: not listed, not opened, no category', async () => {
    await service.apply(OPTIONS, WHO);
    for (const slug of SLUGS) expect(await store.findActiveBySlug(slug)).toBeNull();
    expect((await store.listCategories()).map(({ slug }) => slug)).not.toContain('games');
    const listed = await store.listProducts({ category: 'games', skip: 0, take: 100 });
    expect(listed.total).toBe(0);
  });

  it('a second run changes nothing, also where the owner has edited since', async () => {
    await service.apply(OPTIONS, WHO);
    const [first] = await productsNow();
    const [sku, removed] = first?.skus ?? [];
    if (first === undefined || sku === undefined || removed === undefined) throw new Error('rows');
    await db.product.update({ where: { id: first.id }, data: { nameUz: 'Ega nomi', sort: 0 } });
    await db.sku.update({
      where: { id: sku.id },
      data: { quantity: 61, supplierSku: 'other/1', markupBps: 2_500, isActive: true },
    });
    await db.sku.delete({ where: { id: removed.id } });
    const before = [await productsNow(), await otherRows(), await db.auditLog.count()];

    const plan = await service.apply({ ...OPTIONS, markupBps: 9_000 }, WHO);

    expect(new Set(plan.map(({ outcome }) => outcome))).toEqual(new Set(['EXISTS']));
    expect([await productsNow(), await otherRows(), await db.auditLog.count()]).toEqual(before);
  });

  it('a code another product already sells: that game is left out, the others are added', async () => {
    const code = 'blood-strike/51_bc';
    const { id } = await db.sku.create({
      data: {
        productId: otherProductId,
        labelUz: '51',
        labelRu: '51',
        quantity: 51,
        supplierSku: code,
        markupBps: 1000,
      },
    });
    try {
      const plan = await service.apply(OPTIONS, WHO);
      const left = plan.filter(({ outcome }) => outcome !== 'ADD');
      expect(left.map(({ game, outcome }) => [game.slug, outcome])).toEqual([
        ['blood-strike', 'CODE_IN_USE'],
      ]);
      expect(await db.product.count({ where: { slug: 'blood-strike' } })).toBe(0);
    } finally {
      await db.sku.delete({ where: { id } });
    }
  });

  it('two runs at once add every game once', async () => {
    await Promise.all([service.apply(OPTIONS, WHO), service.apply(OPTIONS, WHO)]);
    expect((await productsNow()).map(({ slug }) => slug)).toEqual(SLUGS);
    expect(await db.sku.count({ where: { supplierSku: { in: CODES } } })).toBe(CODES.length);
  });

  it('a bad reason or operator is refused before anything is written', async () => {
    await expect(service.apply(OPTIONS, { ...WHO, reason: 'short' })).rejects.toThrow();
    await expect(service.apply(OPTIONS, { ...WHO, actor: { operator: ' x' } })).rejects.toThrow();
    expect(await productsNow()).toEqual([]);
  });

  it('a development database may also get the simulated route, switched on', async () => {
    await service.apply({ ...OPTIONS, simRoute: true }, WHO);
    for (const { routes } of await productsNow()) {
      expect(routes.map((r) => [r.adapter, r.priority, r.isEnabled]).sort()).toEqual([
        ['BUYPIN', 1, false],
        ['SIM_GAMES', 2, true],
      ]);
    }
  });
});
