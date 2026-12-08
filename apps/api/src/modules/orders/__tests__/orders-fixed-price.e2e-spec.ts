import { CreateOrderResponseSchema } from '@repo/shared';
import { useOrdersE2e } from './orders-e2e.helpers';

// D-87: a package's fixed price is read only when a quote is priced. An order charges exactly what
// its quote locked, whatever the package's fixed price is by then (set, changed or cleared).
describe('POST /orders (e2e): the order charges the quote, not the current fixed price (D-87)', () => {
  const t = useOrdersE2e();

  it('a quote locked at 550 000, then the fixed price set and changed: the order is 550 000', async () => {
    const db = t.db();
    const { skuId } = t.catalog();
    const user = await t.newUser();
    await t.fund(user.id, 2_000_000n);
    const quote = await t.quote(user.id, { priceTiyin: 550_000n });

    for (const fixedPriceTiyin of [600_000n, 450_000n]) {
      await db.sku.update({ where: { id: skuId }, data: { fixedPriceTiyin } });
    }
    const res = await t.order(user, quote.id);
    expect(res.status).toBe(201);
    const { order } = CreateOrderResponseSchema.parse(res.body.data);
    expect([order.priceTiyin, order.totalTiyin]).toEqual(['550000', '550000']);
    const row = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect([row.priceTiyin, row.maxCostMinor]).toEqual([quote.priceTiyin, quote.maxCostMinor]);
    const debits = await db.ledgerEntry.findMany({
      where: { userId: user.id, kind: 'PURCHASE' },
      select: { amountTiyin: true, refId: true },
    });
    expect(debits).toEqual([{ amountTiyin: -550_000n, refId: order.id }]);

    // Cleared again: a later quote's order is still just its quote.
    await db.sku.update({ where: { id: skuId }, data: { fixedPriceTiyin: null } });
    const second = await t.quote(user.id, { priceTiyin: 600_000n });
    const next = CreateOrderResponseSchema.parse((await t.order(user, second.id)).body.data);
    expect(next.order.totalTiyin).toBe('600000');
  });
});
