import { CreateOrderResponseSchema } from '@repo/shared';
import { insertQuote } from './orders-e2e.fixtures';
import { newKey, useOrdersE2e } from './orders-e2e.helpers';

// D-109: the pack's supplier code changes between the quote and the purchase. On the real app and
// database: a quote not sold yet is refused and nothing is written; an order already paid is still
// answered to its own Idempotency-Key (D-49).
describe('POST /orders (e2e): the supplier code of the quote (D-109)', () => {
  const t = useOrdersE2e();

  it('a changed code: 410 and no debit; the replay of a paid order is still 201', async () => {
    const db = t.db();
    const { skuId, productId } = t.catalog();
    const setCode = (supplierSku: string) =>
      db.sku.update({ where: { id: skuId }, data: { supplierSku } });
    await setCode('e2e/50');
    const cost = await db.costSnapshot.create({
      data: {
        productId,
        skuId,
        adapter: 'E2E_SUPPLIER',
        currency: 'TON',
        basisQuantity: 50,
        costMinor: 1_000n,
        supplierSku: 'e2e/50',
        source: 'e2e-orders',
        createdAt: new Date('2020-01-01T00:00:00.000Z'),
      },
    });
    const user = await t.newUser();
    await t.fund(user.id, 2_000_000n);
    const catalog = { ...t.catalog(), costSnapshotId: cost.id };
    const sold = await insertQuote(db, catalog, user.id);
    const late = await insertQuote(db, catalog, user.id);
    const key = newKey();
    const first = await t.order(user, sold.id, { key });
    expect(first.status).toBe(201);
    const { order } = CreateOrderResponseSchema.parse(first.body.data);

    await setCode('e2e/100');
    const refused = await t.order(user, late.id);
    expect([refused.status, refused.body.error?.code]).toEqual([410, 'QUOTE_EXPIRED']);
    const replay = await t.order(user, sold.id, { key });
    expect(replay.status).toBe(201);
    expect(CreateOrderResponseSchema.parse(replay.body.data).order.id).toBe(order.id);

    expect(await db.order.count({ where: { userId: user.id } })).toBe(1);
    expect(await db.ledgerEntry.count({ where: { userId: user.id, kind: 'PURCHASE' } })).toBe(1);
    expect((await db.quote.findUniqueOrThrow({ where: { id: late.id } })).usedAt).toBeNull();
  });
});
