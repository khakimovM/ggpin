import { Prisma, type PrismaClient } from '@repo/db';
import type { NON_PANEL_AUDIT_ACTIONS, ProductInput } from '@repo/shared';
import type { Db } from '../../../infra/prisma/db';

export interface NewGameProduct {
  readonly product: Omit<Prisma.ProductUncheckedCreateInput, 'id' | 'skus' | 'routes'>;
  readonly routes: readonly Omit<Prisma.ProductRouteUncheckedCreateInput, 'id' | 'productId'>[];
  readonly skus: readonly Omit<Prisma.SkuUncheckedCreateInput, 'id' | 'productId'>[];
}

export interface GamesAudit {
  readonly action:
    | Extract<(typeof NON_PANEL_AUDIT_ACTIONS)[number], 'CATEGORY_CREATE' | 'PRODUCT_CREATE'>
    | 'PRODUCT_UPDATE';
  readonly targetType: 'Category' | 'Product';
  readonly targetId: string;
  readonly before?: Prisma.InputJsonObject;
  readonly after: Prisma.InputJsonObject;
  readonly reason: string;
  readonly ip: string | null;
}

/** What the form sync needs of a stored game. `inputSchema` is unparsed JSON. */
export type GameFormRow = Prisma.ProductGetPayload<{ select: typeof FORM_SELECT }>;

const FORM_SELECT = {
  id: true,
  slug: true,
  isActive: true,
  deliveryType: true,
  inputSchema: true,
} as const;

/** What the help sync needs of a stored game (`catalog-games --sync-help`). */
export type GameHelpRow = Prisma.ProductGetPayload<{ select: typeof HELP_SELECT }>;

const HELP_SELECT = { id: true, slug: true, helpUz: true, helpRu: true } as const;

// The lock of `db:seed` (packages/db/prisma/seed/seed-catalog.ts): the two writers of new catalog
// rows never run at once, so "look, then insert" cannot insert twice.
const CATALOG_SEED_LOCK_KEY = 7_303_001;

/**
 * Inserts and reads, and two updates: the id form of a switched-off product and the empty help texts
 * of a product. No delete, and no other column of an existing row can change.
 */
export class GamesImportRepository {
  constructor(private readonly client: PrismaClient) {}

  /** A transaction PostgreSQL itself refuses to write in (the dry run). */
  readOnly<T>(read: (tx: Db) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return read(tx);
    });
  }

  write<T>(work: (tx: Db) => Promise<T>): Promise<T> {
    return this.client.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CATALOG_SEED_LOCK_KEY}::bigint)`;
        return work(tx);
      },
      { timeout: 30_000 },
    );
  }

  async existingSlugs(tx: Db, slugs: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await tx.product.findMany({
      where: { slug: { in: [...slugs] } },
      select: { slug: true },
    });
    return new Set(rows.map((row) => row.slug));
  }

  async usedCodes(tx: Db, codes: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await tx.sku.findMany({
      where: { supplierSku: { in: [...codes] } },
      select: { supplierSku: true },
    });
    return new Set(rows.flatMap((row) => (row.supplierSku === null ? [] : [row.supplierSku])));
  }

  async categoryId(tx: Db, slug: string): Promise<string | null> {
    const row = await tx.category.findUnique({ where: { slug }, select: { id: true } });
    return row?.id ?? null;
  }

  async createCategory(tx: Db, data: Prisma.CategoryCreateInput): Promise<string> {
    return (await tx.category.create({ data, select: { id: true } })).id;
  }

  /** The last place of the catalog's order: new products go after it. */
  async lastProductSort(tx: Db): Promise<number> {
    return (await tx.product.aggregate({ _max: { sort: true } }))._max.sort ?? 0;
  }

  async createProduct(tx: Db, { product, routes, skus }: NewGameProduct): Promise<string> {
    const row = await tx.product.create({
      data: { ...product, routes: { create: [...routes] }, skus: { create: [...skus] } },
      select: { id: true },
    });
    return row.id;
  }

  /** `FOR NO KEY UPDATE`, like the panel's catalog writes (admin-catalog-write.repository.ts). */
  async lockProducts(tx: Db, slugs: readonly string[]): Promise<void> {
    await tx.$queryRaw`
      SELECT "id" FROM "Product" WHERE "slug" IN (${Prisma.join([...slugs])})
      ORDER BY "id" FOR NO KEY UPDATE`;
  }

  forms(tx: Db, slugs: readonly string[]): Promise<GameFormRow[]> {
    return tx.product.findMany({ where: { slug: { in: [...slugs] } }, select: FORM_SELECT });
  }

  /** Throws (and so rolls back) when the product is on sale. */
  async updateInactiveForm(tx: Db, id: string, inputSchema: ProductInput): Promise<void> {
    await tx.product.update({
      where: { id, isActive: false },
      data: { inputSchema },
      select: { id: true },
    });
  }

  helps(tx: Db, slugs: readonly string[]): Promise<GameHelpRow[]> {
    return tx.product.findMany({ where: { slug: { in: [...slugs] } }, select: HELP_SELECT });
  }

  /** Throws (and so rolls back) when either help text is no longer empty. */
  async fillEmptyHelp(
    tx: Db,
    id: string,
    help: { readonly helpUz: string; readonly helpRu: string },
  ): Promise<void> {
    await tx.product.update({
      where: { id, helpUz: null, helpRu: null },
      data: { ...help },
      select: { id: true },
    });
  }

  async createAudit(tx: Db, audit: GamesAudit): Promise<void> {
    await tx.auditLog.create({ data: { ...audit, actorType: 'CLI' }, select: { id: true } });
  }
}
