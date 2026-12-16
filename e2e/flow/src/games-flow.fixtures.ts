import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@repo/db';
import { SimulatedGamesPrices } from '../../../apps/worker/src/adapters/simulator/simulated-games-prices';
import { buildE2eEnv } from '../../../apps/worker/src/config/__tests__/e2e-env';
import { CostSyncService } from '../../../apps/worker/src/pricing-sync/cost-sync.service';
import { SIMULATED_FX_RATES } from '../../../apps/worker/src/pricing-sync/fx-sources/simulated-fx.source';

// The product of the game order flow (games-order-flow.e2e-spec.ts) and its prices.

export const DIAMONDS = 86;
/** The supplier's code of the pack (D-108): priced with it, sent with it. */
export const CODE = 'sim-mlbb/86';
/** 86 x 0.015 USDT = 1.29 USDT. */
export const COST_MICRO_USDT = 1_290_000n;
/** A game product with one pack, routed to the simulated supplier. */
export async function createGameProduct(db: PrismaClient) {
  const tag = randomBytes(4).toString('hex');
  const product = await db.product.create({
    data: {
      slug: `flow-game-${tag}`,
      category: { create: { slug: `flow-game-cat-${tag}`, nameUz: 'Game', nameRu: 'Game' } },
      nameUz: 'Flow Game',
      nameRu: 'Flow Game',
      imageUrl: 'https://example.test/game.png',
      deliveryType: 'GAME_ID',
      inputSchema: [
        { key: 'playerId', type: 'digits', min: 5, max: 20, label: 'fields.playerId' },
        { key: 'zone', type: 'digits', min: 3, max: 5, label: 'fields.zone' },
      ],
      isActive: true,
      allowCustomQty: false,
      routes: { create: { adapter: 'SIM_GAMES', priority: 1 } },
      skus: {
        create: {
          quantity: DIAMONDS,
          labelUz: '86 💎',
          labelRu: '86 💎',
          supplierSku: CODE,
          markupBps: 1000,
        },
      },
    },
    include: { skus: true },
  });
  return { productId: product.id, skuId: product.skus[0]?.id ?? '' };
}

/**
 * The worker's real cost sync over this suite's product alone, so no other product is repriced, and
 * the simulator's USDT rate (its row id is returned). Reading the candidates and the route health are not covered here.
 */
export async function syncGamePrices(
  db: PrismaClient,
  { productId, skuId }: { readonly productId: string; readonly skuId: string },
): Promise<string> {
  const env = buildE2eEnv();
  const prices = new SimulatedGamesPrices(env);
  const sync = new CostSyncService(env, [prices], {
    listCostCandidates: () =>
      Promise.resolve([
        {
          productId,
          slug: 'flow-game',
          isActive: true,
          allowCustomQty: false,
          routes: [{ adapter: 'SIM_GAMES', isEnabled: true }],
          skus: [{ id: skuId, quantity: DIAMONDS, supplierSku: CODE, isActive: true }],
        },
      ]),
    insertCostSnapshots: async (rows) =>
      (await db.costSnapshot.createMany({ data: [...rows] })).count,
  });
  await expect(sync.run()).resolves.toEqual({ products: 1, snapshots: 1 });
  const fx = await db.fxRate.create({
    data: { pair: 'USDT_UZS', rate: SIMULATED_FX_RATES.USDT_UZS, source: 'simulator' },
  });
  return fx.id;
}
