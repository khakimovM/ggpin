import { Logger } from '@nestjs/common';
import {
  BUYPIN_COST_ADAPTER,
  LIVE_BUYPIN_COST_SOURCE,
  applyMarkup,
  fragmentProductKind,
} from '@repo/shared';
import type { CostLine, CostSource } from '../../pricing-sync/cost-sources/cost-source';
import type { BuypinClient } from './buypin-client';
import type { BuypinGame } from './buypin-games';
import { BuypinError } from './buypin-http';
import { parseBuypinSku } from './buypin-sku';

/** What the cost sync hands over: a product's active packs with the supplier code of each. */
export interface BuypinCostProduct {
  readonly productId: string;
  readonly slug: string;
  readonly allowCustomQty: boolean;
  readonly skus: readonly {
    readonly id: string;
    readonly quantity: number;
    /** `Sku.supplierSku` as read for this run: exactly this code is priced (D-108 (1)). */
    readonly supplierSku: string | null;
  }[];
}

/**
 * Absolute bounds of one price, in micro-USDT (0.05 .. 1000 USD). They catch only an absurd number: a
 * pack of 50 USD listed at 5 USD is inside them and would be believed. There is NO guard against a
 * price jump here (D-35 (f) has one for Fragment); it has to come with the payout slice (B4), before
 * this source is bound to the cost sync.
 */
export const BUYPIN_PRICE_BOUNDS = Object.freeze({ min: 50_000n, max: 1_000_000_000n });

/**
 * The live BuyPin cost (D-108): the price list under our key is final USD, raised by
 * BUYPIN_COST_SURCHARGE_BPS and rounded UP (a cost is never short). One request per game of the
 * product. A pack without a code of ours, not in the list as buyable and automatic, or outside the
 * (wide) bounds gets no row: its quotes stop only once the last row is COST_MAX_AGE_MS old. A game whose
 * list failed leaves its own packs unpriced, not the packs of the product's other games; when no list
 * could be read at all the whole run of the product fails.
 */
export class BuypinCostSource implements CostSource {
  readonly adapter = BUYPIN_COST_ADAPTER;
  /** Not a `live:` name (storedSourceLabel refuses one): every row carries the live label itself. */
  readonly name = 'buypin';
  readonly simulated = false;
  readonly live = true;
  private readonly logger = new Logger(BuypinCostSource.name);

  constructor(
    private readonly client: Pick<BuypinClient, 'prices'>,
    private readonly surchargeBps: number,
  ) {}

  async costs(product: BuypinCostProduct): Promise<readonly CostLine[]> {
    // A route set by mistake must not price Stars, Premium or anything without fixed packs.
    if (product.allowCustomQty || fragmentProductKind(product.slug) !== null) return [];
    const lists = new Map<BuypinGame, ReadonlyMap<string, bigint> | BuypinError>();
    const lines: CostLine[] = [];
    for (const pack of product.skus) {
      const code = parseBuypinSku(pack.supplierSku);
      if (code === null) {
        this.logger.warn(`cost sync: ${product.slug} pack ${pack.id} has no BuyPin code`);
        continue;
      }
      const list = lists.get(code.game) ?? (await this.listOf(code.game));
      lists.set(code.game, list);
      if (list instanceof BuypinError) continue;
      const price = list.get(code.productId);
      if (
        price === undefined ||
        price < BUYPIN_PRICE_BOUNDS.min ||
        price > BUYPIN_PRICE_BOUNDS.max
      ) {
        const why = price === undefined ? 'not for sale now' : 'out of bounds';
        this.logger.warn(`cost sync: ${code.game}/${code.productId} not priced (${why})`);
        continue;
      }
      lines.push({
        skuId: pack.id,
        basisQuantity: pack.quantity,
        currency: 'USDT',
        costMinor: applyMarkup(price, this.surchargeBps, 'up'),
        source: LIVE_BUYPIN_COST_SOURCE,
      });
    }
    const answers = [...lists.values()];
    const [failure] = answers.filter((list) => list instanceof BuypinError);
    if (failure !== undefined && answers.every((list) => list instanceof BuypinError))
      throw failure;
    return lines;
  }

  /** The list, or why it could not be read: asked once per run, also when it failed. */
  private async listOf(game: BuypinGame): Promise<ReadonlyMap<string, bigint> | BuypinError> {
    try {
      return await this.client.prices(game);
    } catch (error) {
      if (!(error instanceof BuypinError)) throw error;
      this.logger.warn(`cost sync: the ${game} price list failed (${error.code})`);
      return error;
    }
  }
}
