import { randomBytes, randomUUID } from 'node:crypto';
import {
  AdminConfirmationBodySchema,
  AdminSkuCreateBodySchema,
  AdminSkuUpdateBodySchema,
  type AdminConfirmationBody,
  type AdminOtpAnswer,
} from '@repo/shared';
import {
  skuBoundAsked,
  skuCreateBound,
  skuUpdateNeedsCode,
} from '../catalog/admin-catalog-sku-step-up';
import type { AdminE2e, Res } from './admin-e2e.api';
import type { Session } from './admin-write.e2e-kit';

// Rows of the admin catalog write e2e (S8a) on the shared *_test database: every category has its
// own `acw-<tag>` slug and so has every product (or it sits in an `acw-` category, the Premium
// stand-in), and is never active unless a suite says so (the store suites list active products
// only). Each suite removes ALL `acw-` rows when it starts (a killed earlier run) and when it
// closes (review M1), in foreign-key order: quote -> cost snapshot -> FX rate -> package ->
// route -> product -> category, like catalog-e2e.helpers.ts. e2e runs in band, so no other
// suite's rows can be in use while one purges.

const API = '/api/v1/admin';
const PREFIX = 'acw-';
/** The `source` of the FX rates a suite writes: the purge removes only these. */
export const ACW_FX_SOURCE = 'e2e-acw';

/** Deletes every row the catalog write suites made (also those of a killed earlier run). */
export async function purgeCatalogRows(db: ReturnType<AdminE2e['db']>): Promise<void> {
  const products = await db.product.findMany({
    where: {
      OR: [{ slug: { startsWith: PREFIX } }, { category: { slug: { startsWith: PREFIX } } }],
    },
    select: { id: true },
  });
  const productIds = products.map((row) => row.id);
  await db.quote.deleteMany({ where: { productId: { in: productIds } } });
  await db.costSnapshot.deleteMany({ where: { productId: { in: productIds } } });
  await db.fxRate.deleteMany({
    where: { source: ACW_FX_SOURCE, quotes: { none: {} }, orders: { none: {} } },
  });
  await db.sku.deleteMany({ where: { productId: { in: productIds } } });
  await db.productRoute.deleteMany({ where: { productId: { in: productIds } } });
  await db.product.deleteMany({ where: { id: { in: productIds } } });
  await db.category.deleteMany({ where: { slug: { startsWith: PREFIX } } });
}

export interface CatalogRows {
  readonly categoryId: string;
  readonly productId: string;
  readonly skuId: string;
  readonly routeId: string;
}

export interface ProductOptions {
  readonly allowCustomQty?: boolean;
  readonly slug?: string;
  readonly isActive?: boolean;
  /** The first package's quantity (default 50). */
  readonly quantity?: number;
}

/** Call once per suite file, after `useAdminE2e()` (its app boots first). */
/** The write kit's code helper (`POST /admin/confirmations` + the code from the bot message). */
export interface CatalogCodes {
  code(who: Session, body: AdminConfirmationBody): Promise<AdminOtpAnswer>;
}

const SKU_PATH = /^skus\/([^/]+)$/;
const NEW_SKU_PATH = /^products\/([^/]+)\/skus$/;

export function catalogKit(t: AdminE2e, codes?: CatalogCodes) {
  const tag = () => randomBytes(5).toString('hex');
  beforeAll(() => purgeCatalogRows(t.db()));
  // The harness runs closers before it deletes the users a quote references.
  t.onClose(() => purgeCatalogRows(t.db()));

  const category = async (): Promise<string> => {
    const id = tag();
    const row = await t.db().category.create({
      data: { slug: `acw-${id}`, nameUz: `ACW kat ${id}`, nameRu: `ACW кат ${id}` },
      select: { id: true },
    });
    return row.id;
  };

  /** A product with one package (markup 15 %) and one FRAGMENT route. */
  const product = async (options: ProductOptions = {}): Promise<CatalogRows> => {
    const id = tag();
    const categoryId = await category();
    const row = await t.db().product.create({
      data: {
        slug: options.slug ?? `acw-${id}`,
        categoryId,
        nameUz: `ACW mahsulot ${id}`,
        nameRu: `ACW товар ${id}`,
        imageUrl: '/assets/products/acw.png',
        deliveryType: 'TG_USERNAME',
        inputSchema: [{ key: 'username', type: 'username' }],
        allowCustomQty: options.allowCustomQty ?? false,
        isActive: options.isActive ?? false,
        ...(options.allowCustomQty === true ? { minQty: 50, maxQty: 10_000 } : {}),
      },
      select: { id: true },
    });
    const quantity = options.quantity ?? 50;
    const sku = await t.db().sku.create({
      data: {
        productId: row.id,
        labelUz: `${String(quantity)} ta`,
        labelRu: `${String(quantity)} шт`,
        quantity,
        markupBps: 1500,
      },
      select: { id: true },
    });
    const route = await t.db().productRoute.create({
      data: { productId: row.id, adapter: 'FRAGMENT', priority: 1 },
      select: { id: true },
    });
    return { categoryId, productId: row.id, skuId: sku.id, routeId: route.id };
  };

  const send = (
    who: Session,
    method: 'POST' | 'PATCH',
    path: string,
    body: object,
    key: string | null = randomUUID(),
  ): Promise<Res> =>
    t.request(
      method,
      `${API}/${path}`,
      t.spa({ cookie: who.cookie, ...(key === null ? {} : { 'idempotency-key': key }) }),
      undefined,
      body,
    );

  /** The code for a confirmation body, or the body as it is when none is issued (any refusal). */
  const askCode = async (who: Session, raw: object, body: object): Promise<object> => {
    const confirmation = AdminConfirmationBodySchema.safeParse(raw);
    if (codes === undefined || !confirmation.success) return body;
    try {
      return { ...body, otp: await codes.code(who, confirmation.data) };
    } catch {
      return body;
    }
  };

  /**
   * K15 A-3: a package write that needs the owner's step-up code gets it first, decided with the
   * API's own rule on the row as stored now (a PATCH: a real price change, or a new size / supplier
   * SKU of a fixed-price package; a new package: a fixed price). Anything else (no change, a bad
   * shape, an unknown SKU) goes as it is and meets the route's own answer, without spending the
   * session's per-minute write budget on a doomed code request. The suites about the code itself
   * (admin-step-up-a3.e2e-spec.ts) call `send` without this.
   */
  const withCode = async (
    who: Session,
    method: 'PATCH' | 'POST',
    path: string,
    body: object,
  ): Promise<object> => {
    if (codes === undefined || 'otp' in body) return body;
    const skuId = method === 'PATCH' ? SKU_PATH.exec(path)?.[1] : undefined;
    if (skuId !== undefined) {
      const asked = AdminSkuUpdateBodySchema.safeParse(body);
      if (!asked.success) return body;
      const row = await t.db().sku.findUnique({
        where: { id: skuId },
        select: {
          markupBps: true,
          minMarginTiyin: true,
          fixedPriceTiyin: true,
          quantity: true,
          supplierSku: true,
        },
      });
      if (row === null || !skuUpdateNeedsCode(row, asked.data)) return body;
      const bound = skuBoundAsked(asked.data);
      return askCode(who, { action: 'catalog.skuUpdate', targetId: skuId, ...bound }, body);
    }
    const productId = method === 'POST' ? NEW_SKU_PATH.exec(path)?.[1] : undefined;
    const created = AdminSkuCreateBodySchema.safeParse(body);
    // Every new package needs the code (SA M-2); a body the schema refuses goes as it is.
    if (productId === undefined || !created.success) return body;
    const bound = skuCreateBound(created.data);
    return askCode(who, { action: 'catalog.skuCreate', targetId: productId, ...bound }, body);
  };

  const patch = async (who: Session, path: string, body: object, key?: string | null) =>
    send(who, 'PATCH', path, await withCode(who, 'PATCH', path, body), key);
  const post = async (who: Session, path: string, body: object, key?: string | null) =>
    send(who, 'POST', path, await withCode(who, 'POST', path, body), key);

  const audits = (action: string, targetId: string) =>
    t.db().auditLog.findMany({ where: { action, targetId }, orderBy: { createdAt: 'asc' } });

  return { category, product, patch, post, send, audits };
}

/** A valid new-package body; override what the case needs. */
export function packageBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    labelUz: '75 ta',
    labelRu: '75 шт',
    quantity: 75,
    markupBps: 1200,
    minMarginTiyin: '0',
    isActive: true,
    sort: 3,
    ...overrides,
  };
}
