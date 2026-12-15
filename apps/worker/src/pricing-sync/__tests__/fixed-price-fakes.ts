import { costSnapshotKey, type CostSnapshot } from '@repo/db';
import type { FxPair } from '@repo/shared';
import type { NoticeQueue } from '../../ton/ton-notifier';
import type { FixedPriceState } from '../fixed-price-state';
import type {
  FixedPriceFx,
  FixedPriceReads,
  FixedPriceSku,
  FxParentRow,
} from '../fixed-price-watch.repository';

// Fakes of the fixed-price watch (D-87 (5)). Synthetic ids and prices only. With TON_UZS 40 000,
// one TON of cost is 4 000 000 tiyin; a fixed price also carries the TON fee of one payout
// (0.05 TON = 200 000) and the worst-case rewards (5 % of the price, SA M-1): with the 750 so'm
// minimum margin the floor is (4 000 000 + 200 000 + 75 000) / 0.95 = 4 500 000 exactly.
export const NOW = new Date('2030-03-01T10:20:00.000Z');
export const DAY_MS = 24 * 60 * 60 * 1_000;
export const TON_RATE: FixedPriceFx = {
  id: 'fxton1',
  pair: 'TON_UZS',
  rate: '40000',
  source: 'manual',
  createdAt: NOW,
};
export const FLOOR_TIYIN = 4_500_000n;

export function fixedSku(over: Partial<FixedPriceSku> = {}): FixedPriceSku {
  return {
    id: 'skufixed1',
    productId: 'prodpremium1',
    allowCustomQty: false,
    quantity: 3,
    markupBps: 1_000,
    minMarginTiyin: 75_000n,
    fixedPriceTiyin: 4_000_000n,
    supplierSku: null,
    ...over,
  };
}

export function snapshot(over: Partial<CostSnapshot> = {}): CostSnapshot {
  return {
    id: 'snap1',
    productId: 'prodpremium1',
    skuId: 'skufixed1',
    adapter: 'FRAGMENT',
    currency: 'TON',
    basisQuantity: 3,
    costMinor: 1_000_000_000n,
    supplierSku: null,
    source: 'fragment',
    createdAt: NOW,
    ...over,
  };
}

export function snapshotsOf(...rows: CostSnapshot[]): ReadonlyMap<string, CostSnapshot> {
  return new Map(rows.map((row) => [costSnapshotKey(row.productId, row.skuId), row]));
}

/** Mutable inputs: a test changes `skus`, `snapshots` or `fx` between runs. */
export class FakeReads implements FixedPriceReads {
  skus: FixedPriceSku[] = [];
  snapshots: ReadonlyMap<string, CostSnapshot> = new Map();
  fx: Partial<Record<FxPair, FixedPriceFx>> = { TON_UZS: TON_RATE };
  failWith: Error | null = null;

  fixedPriceSkus(): Promise<FixedPriceSku[]> {
    return this.failWith === null ? Promise.resolve(this.skus) : Promise.reject(this.failWith);
  }

  freshSnapshots(): Promise<ReadonlyMap<string, CostSnapshot>> {
    return Promise.resolve(this.snapshots);
  }

  freshFxRate(pair: FxPair): Promise<FixedPriceFx | null> {
    return Promise.resolve(this.fx[pair] ?? null);
  }

  /** Parent rows of derived rates, by id. */
  parents: FxParentRow[] = [];

  fxRatesByIds(ids: readonly string[]): Promise<FxParentRow[]> {
    return Promise.resolve(this.parents.filter((row) => ids.includes(row.id)));
  }
}

export class MemoryState implements FixedPriceState {
  readonly below = new Set<string>();

  markBelow(skuId: string): Promise<void> {
    this.below.add(skuId);
    return Promise.resolve();
  }

  wasBelow(skuId: string): Promise<boolean> {
    return Promise.resolve(this.below.has(skuId));
  }

  clear(skuId: string): Promise<void> {
    this.below.delete(skuId);
    return Promise.resolve();
  }
}

/** Like BullMQ: an `add` whose job id is already there is dropped. `failNext` rejects adds. */
export class DedupeQueue implements NoticeQueue {
  readonly jobs = new Map<string, unknown>();
  failNext = 0;

  add(_name: string, data: unknown, options: { readonly jobId: string }): Promise<unknown> {
    if (this.failNext > 0) {
      this.failNext -= 1;
      return Promise.reject(new Error('redis down'));
    }
    if (!this.jobs.has(options.jobId)) this.jobs.set(options.jobId, data);
    return Promise.resolve({ id: options.jobId });
  }

  ids(): string[] {
    return [...this.jobs.keys()];
  }
}
