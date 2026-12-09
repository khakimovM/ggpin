import { Logger } from '@nestjs/common';
import { derivedFxSource, type CostCurrency } from '@repo/shared';
import { FixedPriceWatch } from '../fixed-price-watch';
import { fixedPriceVerdict } from '../fixed-price-verdict';
import type { FixedPriceFx } from '../fixed-price-watch.repository';
import {
  DedupeQueue,
  FakeReads,
  MemoryState,
  NOW,
  TON_RATE,
  fixedSku,
  snapshot,
  snapshotsOf,
} from './fixed-price-fakes';

// D-87 review CR M2 / SA I-2: the watch refuses simulated inputs exactly like the api's price book
// (shared costSnapshotSimulated / fxRateSimulated): a simulator cost row, a simulator rate, or a
// derived TON_UZS rate whose parents are simulated, missing or malformed is `unknown` (no alert,
// the mark is kept). Synthetic ids only. The fixture pack (fixed 40 000 so'm) is below its floor.
// The parents recompute to the derived 40 000 (3.2 × 12 500) and are fresh (D-35 (h)).
const TON_USDT = {
  id: 'fxtonusdt1',
  pair: 'TON_USDT',
  rate: '3.2',
  source: 'binance',
  createdAt: NOW,
};
const USDT_UZS = {
  id: 'fxusdtuzs1',
  pair: 'USDT_UZS',
  rate: '12500',
  source: 'cbu',
  createdAt: NOW,
};
const DERIVED: FixedPriceFx = {
  ...TON_RATE,
  source: derivedFxSource(TON_USDT.id, USDT_UZS.id),
};

describe('fixed-price watch: simulated inputs (CR M2)', () => {
  let reads: FakeReads;
  let state: MemoryState;
  let queue: DedupeQueue;
  let watch: FixedPriceWatch;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    reads = new FakeReads();
    state = new MemoryState();
    queue = new DedupeQueue();
    watch = new FixedPriceWatch(reads, state, queue);
    reads.skus = [fixedSku()];
    reads.snapshots = snapshotsOf(snapshot());
  });

  afterEach(() => jest.restoreAllMocks());

  it('a simulator cost row is unknown (verdict and run)', async () => {
    const simulated = snapshotsOf(snapshot({ source: 'simulator' }));
    const fx = new Map<CostCurrency, FixedPriceFx | null>([['TON', TON_RATE]]);
    expect(fixedPriceVerdict(fixedSku(), simulated, fx)).toBe('unknown');
    reads.snapshots = simulated;
    expect(await watch.run(NOW)).toMatchObject({ below: 0, unknown: 1 });
    expect(queue.ids()).toEqual([]);
  });

  it('a simulator rate is unknown', async () => {
    reads.fx = { TON_UZS: { ...TON_RATE, source: 'simulator' } };
    expect(await watch.run(NOW)).toMatchObject({ below: 0, unknown: 1 });
    expect(queue.ids()).toEqual([]);
  });

  it('a derived rate of two real parents prices the pack', async () => {
    reads.fx = { TON_UZS: DERIVED };
    reads.parents = [TON_USDT, USDT_UZS];
    expect(await watch.run(NOW)).toMatchObject({ below: 1, unknown: 0 });
    expect(queue.ids()).toHaveLength(1);
  });

  it.each([
    ['a simulator parent', [{ ...TON_USDT, source: 'simulator' }, USDT_UZS]],
    ['a derived parent', [TON_USDT, { ...USDT_UZS, source: 'derived:a*b' }]],
    ['a missing parent', [TON_USDT]],
    ['parents of the wrong pairs', [{ ...TON_USDT, pair: 'USDT_UZS' }, USDT_UZS]],
    // D-35 (h): the derived rate must recompute from its parents, and they must be fresh.
    ['parents that do not multiply to it', [{ ...TON_USDT, rate: '3.3' }, USDT_UZS]],
    ['a stale parent', [TON_USDT, { ...USDT_UZS, createdAt: new Date(NOW.getTime() - 1_800_001) }]],
  ])('a derived rate with %s is unknown, and a stored mark is kept', async (_case, parents) => {
    state.below.add('skufixed1');
    reads.skus = [fixedSku({ fixedPriceTiyin: 9_000_000n })];
    reads.fx = { TON_UZS: DERIVED };
    reads.parents = parents;
    expect(await watch.run(NOW)).toMatchObject({ below: 0, restored: 0, unknown: 1 });
    expect(queue.ids()).toEqual([]);
    expect(state.below.has('skufixed1')).toBe(true);
  });
});
