import type {
  AdminCategoryListResponse,
  AdminProductDetailResponse,
  AdminProductListResponse,
} from '@repo/shared';
import { iso } from '../read/admin-read-view';
import { NO_ROUTE_HEALTH, type RouteHealthLookup } from './adapter-health.reader';
import type {
  AdminCategorySource,
  AdminProductDetailSource,
  AdminProductRowSource,
} from './admin-catalog-read.repository';

type Sku = AdminProductDetailResponse['skus'][number];
type Route = AdminProductDetailResponse['routes'][number];

// Every field is named (SA-S4-4): a column added to a select later never rides along into a
// response by a spread; the strict shared schemas then catch anything the mapper forgot.

export function toAdminCategory(category: AdminCategorySource): AdminCategoryListResponse[number] {
  return {
    id: category.id,
    slug: category.slug,
    nameUz: category.nameUz,
    nameRu: category.nameRu,
    sort: category.sort,
    productsCount: category._count.products,
  };
}

export function toAdminProductRow(
  product: AdminProductRowSource,
): AdminProductListResponse[number] {
  return {
    id: product.id,
    slug: product.slug,
    categoryId: product.categoryId,
    nameUz: product.nameUz,
    nameRu: product.nameRu,
    imageUrl: product.imageUrl,
    deliveryType: product.deliveryType,
    isActive: product.isActive,
    isFeatured: product.isFeatured,
    sort: product.sort,
    activeSkusCount: product._count.skus,
    routesEnabledCount: product._count.routes,
  };
}

export const toAdminSku = (sku: AdminProductDetailSource['skus'][number]): Sku => ({
  id: sku.id,
  tab: sku.tab,
  labelUz: sku.labelUz,
  labelRu: sku.labelRu,
  quantity: sku.quantity,
  supplierSku: sku.supplierSku,
  markupBps: sku.markupBps,
  minMarginTiyin: sku.minMarginTiyin.toString(),
  fixedPriceTiyin: sku.fixedPriceTiyin === null ? null : sku.fixedPriceTiyin.toString(),
  isActive: sku.isActive,
  sort: sku.sort,
});

/**
 * Route health is what the fulfillment worker publishes under `adapter:health:<code>`
 * (AdapterHealthReader): OK, DEGRADED (BuyPin `readonly`: looks, never sells) or DOWN (off, a
 * plan, the key, the balance...). An adapter that publishes nothing, a worker that stopped (the
 * value's TTL ran out) or an answer read without the lookup (the write responses: the panel
 * refetches the GET after every write) is UNKNOWN with no check time.
 */
export const toAdminRoute = (
  route: AdminProductDetailSource['routes'][number],
  healthOf: RouteHealthLookup = NO_ROUTE_HEALTH,
): Route => {
  const published = healthOf.get(route.adapter);
  return {
    id: route.id,
    adapter: route.adapter,
    priority: route.priority,
    isEnabled: route.isEnabled,
    health: published?.health ?? 'UNKNOWN',
    healthCheckedAt: published === undefined ? null : iso(published.checkedAt),
  };
};

export function toAdminProductDetail(
  product: AdminProductDetailSource,
  healthOf: RouteHealthLookup = NO_ROUTE_HEALTH,
): AdminProductDetailResponse {
  return {
    ...toAdminProductRow(product),
    descriptionUz: product.descriptionUz,
    descriptionRu: product.descriptionRu,
    helpUz: product.helpUz,
    helpRu: product.helpRu,
    regionBadge: product.regionBadge,
    isAuto: product.isAuto,
    allowCustomQty: product.allowCustomQty,
    minQty: product.minQty,
    maxQty: product.maxQty,
    skus: product.skus.map(toAdminSku),
    routes: product.routes.map((route) => toAdminRoute(route, healthOf)),
    updatedAt: iso(product.updatedAt),
  };
}
