import { Logger } from '@nestjs/common';
import {
  BUYPIN_ADAPTER,
  LIVE_BUYPIN_COST_SOURCE,
  amountMovesMoreThan,
  fragmentProductKind,
  type PriceAlertCause,
} from '@repo/shared';
import type {
  CostLine,
  CostProduct,
  CostRun,
  CostSku,
  CostSource,
} from '../../pricing-sync/cost-sources/cost-source';
import type { LivePriceRepository } from '../../pricing-sync/live-price.repository';
import type { PriceAlerts } from '../../pricing-sync/price-alert.queue';
import { latestAnchorCreatedAt } from '../../pricing-sync/pricing-sync.repository';
import type { BuypinClient } from './buypin-client';
import type { BuypinGame } from './buypin-games';
import { BuypinError } from './buypin-http';
import { buypinCost, buypinPriceInBounds } from './buypin-price';
import { parseBuypinSku } from './buypin-sku';

/**
 * A pack's cost more than this away from its last one is not believed (20 %, either way): too low
 * would sell at a loss, too high would sell to nobody. The same rule as D-35 (f) for Fragment.
 */
export const BUYPIN_MAX_JUMP_BPS = 2_000;
/** The last price of the same pack and code is looked for in this window. */
export const BUYPIN_JUMP_WINDOW_MS = 24 * 3_600_000;

type PriceList = ReadonlyMap<string, bigint>;
type Lists = Map<BuypinGame, PriceList | BuypinError>;
type Priced = { readonly line: CostLine } | { readonly cause: PriceAlertCause };

/**
 * The live BuyPin cost (D-108): the price list under our key is final USD, raised by
 * BUYPIN_COST_SURCHARGE_BPS and rounded UP (a cost is never short). One request per game and sync run,
 * whatever number of products its packs are in: the READ budget holds one list of every game. A pack
 * without a code of ours, or not in the list as buyable and automatic, gets no row: its quotes stop
 * once the last row is COST_MAX_AGE_MS old. A price outside the bounds (BOUNDS) or far from the last
 * one (JUMP) gets no row either and the owner is told, and so he is when a list was read and no pack
 * of the product has a price in it (EMPTY): the product is leaving the shop.
 *
 * A game whose list failed leaves its own packs unpriced, not the packs of the product's other games;
 * when no list could be read at all the whole run of the product fails. No price alert for that: a
 * supplier that does not answer is BuypinHealth's to tell.
 */
export class BuypinCostSource implements CostSource {
  readonly adapter = BUYPIN_ADAPTER;
  /** Not a `live:` name (storedSourceLabel refuses one): every row carries the live label itself. */
  readonly name = 'buypin';
  readonly simulated = false;
  readonly live = true;
  private readonly logger = new Logger(BuypinCostSource.name);
  /** The lists of a run, gone with it: a price is never read in one run and stored in another. */
  private readonly runs = new WeakMap<CostRun, Lists>();

  constructor(
    private readonly client: Pick<BuypinClient, 'prices'>,
    private readonly surchargeBps: number,
    private readonly reads: Pick<LivePriceRepository, 'dbNow' | 'previousCost'>,
    private readonly alerts: PriceAlerts,
  ) {}

  async costs(product: CostProduct, run?: CostRun): Promise<readonly CostLine[]> {
    // A route set by mistake must not price Stars, Premium or anything without fixed packs.
    if (product.allowCustomQty || fragmentProductKind(product.slug) !== null) return [];
    const now = await this.reads.dbNow();
    const shared = this.listsOf(run);
    const lists: Lists = new Map();
    const listed = new Map<BuypinGame, number>();
    const lines: CostLine[] = [];
    for (const pack of product.skus) {
      const code = parseBuypinSku(pack.supplierSku);
      if (code === null || pack.supplierSku === null) {
        this.logger.warn(`cost sync: ${product.slug} pack ${pack.id} has no BuyPin code`);
        continue;
      }
      const list = shared.get(code.game) ?? (await this.listOf(code.game));
      shared.set(code.game, list);
      lists.set(code.game, list);
      if (list instanceof BuypinError) continue;
      const price = list.get(code.productId);
      listed.set(code.game, (listed.get(code.game) ?? 0) + (price === undefined ? 0 : 1));
      if (price === undefined) {
        this.logger.warn(`cost sync: ${pack.supplierSku} not priced (not for sale now)`);
        continue;
      }
      const priced = await this.priced(product, { ...pack, code: pack.supplierSku }, price, now);
      if ('line' in priced) {
        lines.push(priced.line);
        continue;
      }
      this.logger.warn(
        `cost sync: ${pack.supplierSku} at ${price.toString()} micro-USD refused (${priced.cause})`,
      );
      await this.alerts.refused('BUYPIN', priced.cause, now);
    }
    if ([...listed.values()].includes(0)) {
      this.logger.warn(`cost sync: ${product.slug}: a price list without any of its packs`);
      await this.alerts.refused('BUYPIN', 'EMPTY', now);
    }
    const answers = [...lists.values()];
    const [failure] = answers.filter((list) => list instanceof BuypinError);
    if (failure !== undefined && answers.every((list) => list instanceof BuypinError)) {
      throw failure;
    }
    return lines;
  }

  private async priced(
    product: CostProduct,
    pack: CostSku & { readonly code: string },
    price: bigint,
    now: Date,
  ): Promise<Priced> {
    if (!buypinPriceInBounds(price)) return { cause: 'BOUNDS' };
    const costMinor = buypinCost(price, this.surchargeBps);
    const previous = await this.reads.previousCost(
      product.productId,
      pack.id,
      LIVE_BUYPIN_COST_SOURCE,
      new Date(now.getTime() - BUYPIN_JUMP_WINDOW_MS),
      latestAnchorCreatedAt(now),
      pack.code,
    );
    if (
      previous !== null &&
      amountMovesMoreThan(previous.costMinor, costMinor, BUYPIN_MAX_JUMP_BPS)
    ) {
      return { cause: 'JUMP' };
    }
    const line: CostLine = {
      skuId: pack.id,
      basisQuantity: pack.quantity,
      currency: 'USDT',
      costMinor,
      source: LIVE_BUYPIN_COST_SOURCE,
    };
    return { line };
  }

  private listsOf(run: CostRun | undefined): Lists {
    const lists =
      (run === undefined ? undefined : this.runs.get(run)) ??
      new Map<BuypinGame, PriceList | BuypinError>();
    if (run !== undefined) this.runs.set(run, lists);
    return lists;
  }

  /** The list, or why it could not be read: asked once per run, also when it failed. */
  private async listOf(game: BuypinGame): Promise<PriceList | BuypinError> {
    try {
      return await this.client.prices(game);
    } catch (error) {
      if (!(error instanceof BuypinError)) throw error;
      this.logger.warn(`cost sync: the ${game} price list failed (${error.code})`);
      return error;
    }
  }
}
