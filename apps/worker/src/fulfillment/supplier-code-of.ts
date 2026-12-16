import type { PrismaClient } from '@repo/db';
import { costPricedBySupplierSku } from '@repo/shared';
import type { SupplierCode } from './fulfill-steps';

/**
 * The supplier code the order's own cost row was asked for (order -> quote -> cost row: all immutable,
 * all NOT NULL) and the pack's code now (D-108 (1)); null when no code priced it. Asked only for a
 * supplier (USDT) order: a TON order is Fragment's, which has no codes, and its path must not depend
 * on reading "Quote", of which the production role may read only these two columns, `id` and
 * `costSnapshotId` (grants.sql).
 */
export async function supplierCodeOf(
  db: Pick<PrismaClient, 'order'>,
  orderId: string,
): Promise<SupplierCode | null> {
  const row = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      quote: {
        select: { costSnapshot: { select: { adapter: true, skuId: true, supplierSku: true } } },
      },
      sku: { select: { supplierSku: true } },
    },
  });
  const { costSnapshot } = row.quote;
  if (!costPricedBySupplierSku(costSnapshot)) return null;
  return {
    adapter: costSnapshot.adapter,
    priced: costSnapshot.supplierSku,
    current: row.sku?.supplierSku ?? null,
  };
}
