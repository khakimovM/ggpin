import { SIMULATOR_SOURCE, fragmentProductKind } from '@repo/shared';
import type {
  CostLine,
  CostProduct,
  CostSource,
} from '../../pricing-sync/cost-sources/cost-source';
import type { SkuRef } from '../fulfillment-adapter';
import { assertSimulatorAllowed, type SimulatorEnv } from './simulator-guard';

/** `ProductRoute.adapter` of the simulated game supplier (PUBG Mobile, Mobile Legends). */
export const SIM_GAMES_ADAPTER = 'SIM_GAMES';

/** FAKE: 0.015 USDT per unit (UC, diamond), in micro-USDT. Not any supplier's price. */
export const SIMULATED_GAME_UNIT_MICRO_USDT = 15_000n;

/**
 * The simulated cost of one game pack. The number comes from its quantity, but like a real supplier
 * it sells by code (D-108): null without one, and for what it does not sell: a Telegram product (a
 * route set by mistake must not price Stars or Premium) and anything that is not a pack.
 */
export function simulatedGameCost(slug: string, sku: SkuRef): bigint | null {
  if (fragmentProductKind(slug) !== null || sku.id === null) return null;
  if (sku.supplierSku === undefined || sku.supplierSku === null) return null;
  if (!Number.isSafeInteger(sku.quantity) || sku.quantity <= 0) return null;
  return SIMULATED_GAME_UNIT_MICRO_USDT * BigInt(sku.quantity);
}

/**
 * FAKE prices of the simulated game supplier: one row per active pack, what its `prepare` charges.
 * Unlike the Stars simulators it is not even built in production (the constructor refuses), so no
 * SIM_GAMES cost row can be written there; the API would refuse one anyway (trusted-sources.ts).
 */
export class SimulatedGamesPrices implements CostSource {
  readonly adapter = SIM_GAMES_ADAPTER;
  readonly name = SIMULATOR_SOURCE;
  readonly simulated = true;

  constructor(env: SimulatorEnv) {
    assertSimulatorAllowed(env);
  }

  costs(product: CostProduct): Promise<readonly CostLine[]> {
    if (product.allowCustomQty) return Promise.resolve([]);
    const lines: CostLine[] = [];
    for (const sku of product.skus) {
      const costMinor = simulatedGameCost(product.slug, sku);
      if (costMinor === null) continue;
      lines.push({ skuId: sku.id, basisQuantity: sku.quantity, currency: 'USDT', costMinor });
    }
    return Promise.resolve(lines);
  }
}
