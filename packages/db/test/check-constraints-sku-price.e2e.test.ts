import { describe, expect, it } from 'vitest';
import { expectCheck } from './check-helpers';
import { db } from './client';
import { createOrder, createUser } from './factories';

// D-87: the owner's fixed package price. NULL (the cost formula) or a whole so'm from 1 so'm up to
// 100 mln so'm (10 000 000 000 tiyin), the same bounds as the admin write.
describe('Sku.fixedPriceTiyin (Sku_fixed_price_check, migration p9_sku_fixed_price)', () => {
  const packageOf = async () => {
    const order = await createOrder(await createUser());
    return { productId: order.productId, labelUz: 'a', labelRu: 'b', quantity: 1, markupBps: 0 };
  };

  it('takes NULL, 1 so‘m and exactly 100 mln so‘m, on insert and on update', async () => {
    const base = await packageOf();
    const formula = await db.sku.create({ data: base });
    expect(formula.fixedPriceTiyin).toBeNull();
    for (const fixedPriceTiyin of [100n, 10_000_000_000n, null]) {
      const row = await db.sku.create({ data: { ...base, fixedPriceTiyin } });
      expect(row.fixedPriceTiyin).toBe(fixedPriceTiyin);
    }
    const updated = await db.sku.update({
      where: { id: formula.id },
      data: { fixedPriceTiyin: 1_500_000n },
    });
    expect(updated.fixedPriceTiyin).toBe(1_500_000n);
    const cleared = await db.sku.update({
      where: { id: formula.id },
      data: { fixedPriceTiyin: null },
    });
    expect(cleared.fixedPriceTiyin).toBeNull();
  });

  it('refuses a part of a so‘m, zero, a negative price and anything above 100 mln so‘m', async () => {
    const base = await packageOf();
    const row = await db.sku.create({ data: base });
    for (const fixedPriceTiyin of [150n, 1n, 0n, -100n, 10_000_000_100n, 10_000_000_001n]) {
      await expectCheck(
        db.sku.create({ data: { ...base, fixedPriceTiyin } }),
        'Sku_fixed_price_check',
      );
      await expectCheck(
        db.sku.update({ where: { id: row.id }, data: { fixedPriceTiyin } }),
        'Sku_fixed_price_check',
      );
    }
  });

  it('is the CHECK the migration wrote', async () => {
    const defs = await db.$queryRaw<{ def: string }[]>`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conname = 'Sku_fixed_price_check'`;
    expect(defs).toHaveLength(1);
    expect(defs[0]?.def).toContain('"fixedPriceTiyin" IS NULL');
    expect(defs[0]?.def).toContain('10000000000');
  });
});
