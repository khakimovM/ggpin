import type { PrismaService } from '../../../infra/prisma/prisma.service';
import type { HeldOrder } from '../held-order';
import { HeldSourcesRepository } from '../held-sources.repository';

// D-108 (1): the reconciler's fresh cost of a HELD order follows the API's rule: a supplier's pack
// row for another code than the pack's current one is no cost at all.

const ORDER = {
  productId: 'prod1',
  skuId: 'sku1',
  quantity: 60,
  costCurrency: 'USDT',
} as HeldOrder;

function freshCost(adapter: string, priced: string | null, current: string | null) {
  const findUnique = jest.fn(() => Promise.resolve({ supplierSku: current }));
  const client = {
    costSnapshot: {
      findFirst: () =>
        Promise.resolve({ costMinor: 900_000n, basisQuantity: 60, supplierSku: priced }),
    },
    sku: { findUnique },
  };
  const prisma = { client } as unknown as PrismaService;
  const cost = new HeldSourcesRepository(prisma).freshCost(ORDER, adapter, Date.now());
  return { cost, findUnique };
}

it.each([
  ['pubg/60', 'pubg/60', 900_000n],
  ['pubg/60', 'pubg/325', null],
  [null, null, null],
])('a supplier row for %s, the pack code now %s: %s', async (priced, current, expected) => {
  await expect(freshCost('SIM_GAMES', priced, current).cost).resolves.toBe(expected);
});

it('a Fragment pack row is taken as before, without reading the pack', async () => {
  const { cost, findUnique } = freshCost('FRAGMENT', null, 'typed by an admin');
  await expect(cost).resolves.toBe(900_000n);
  expect(findUnique).not.toHaveBeenCalled();
});
