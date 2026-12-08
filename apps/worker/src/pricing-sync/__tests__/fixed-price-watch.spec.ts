import { Logger } from '@nestjs/common';
import { fixedPriceAlertRef, notifyJobId, type NotifyJob } from '@repo/shared';
import { FixedPriceWatch } from '../fixed-price-watch';
import {
  DAY_MS,
  DedupeQueue,
  FakeReads,
  MemoryState,
  NOW,
  TON_RATE,
  fixedSku,
  snapshot,
  snapshotsOf,
} from './fixed-price-fakes';

type Kind = 'fixedPriceBelowFloor' | 'fixedPriceRestored';

const idOf = (alert: Kind, skuId: string, at: Date = NOW): string =>
  notifyJobId({ kind: 'OWNER_ALERT', alert, refId: fixedPriceAlertRef(skuId, at.getTime()) });

describe('FixedPriceWatch (D-87 (5))', () => {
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

  it('a pack below its floor: one alert with ids only, and the pack is marked', async () => {
    const result = await watch.run(NOW);

    expect(result).toEqual({ checked: 1, below: 1, restored: 0, unknown: 0 });
    expect(queue.ids()).toEqual([idOf('fixedPriceBelowFloor', 'skufixed1')]);
    const job: unknown = queue.jobs.get(idOf('fixedPriceBelowFloor', 'skufixed1'));
    expect(job).toEqual({
      kind: 'OWNER_ALERT',
      alert: 'fixedPriceBelowFloor',
      refId: fixedPriceAlertRef('skufixed1', NOW.getTime()),
    } satisfies NotifyJob);
    expect(state.below.has('skufixed1')).toBe(true);
  });

  it('at most one alert per pack and day; the next UTC day names it once more', async () => {
    for (let run = 0; run < 5; run += 1) {
      await watch.run(new Date(NOW.getTime() + run * 5 * 60_000));
    }
    expect(queue.ids()).toEqual([idOf('fixedPriceBelowFloor', 'skufixed1')]);

    const tomorrow = new Date(NOW.getTime() + DAY_MS);
    await watch.run(tomorrow);
    await watch.run(new Date(tomorrow.getTime() + 5 * 60_000));
    expect(queue.ids()).toEqual([
      idOf('fixedPriceBelowFloor', 'skufixed1'),
      idOf('fixedPriceBelowFloor', 'skufixed1', tomorrow),
    ]);
  });

  it('a pack that never was below says nothing; nor does a pack without a fixed price', async () => {
    // The repository only lists packs WITH a fixed price (fixedPriceTiyin IS NOT NULL, e2e): a
    // pack priced by the formula never reaches the watch, so an empty list queues nothing.
    reads.skus = [];
    expect(await watch.run(NOW)).toEqual({ checked: 0, below: 0, restored: 0, unknown: 0 });

    reads.skus = [fixedSku({ fixedPriceTiyin: 4_500_000n })];
    expect(await watch.run(NOW)).toEqual({ checked: 1, below: 0, restored: 0, unknown: 0 });
    expect(queue.ids()).toEqual([]);
    expect(state.below.size).toBe(0);
  });

  it('back above the floor: `restored` once, the mark goes, later runs say nothing', async () => {
    await watch.run(NOW);
    reads.skus = [fixedSku({ fixedPriceTiyin: 4_500_000n })];

    const later = new Date(NOW.getTime() + 5 * 60_000);
    expect(await watch.run(later)).toEqual({ checked: 1, below: 0, restored: 1, unknown: 0 });
    expect(await watch.run(new Date(later.getTime() + 5 * 60_000))).toMatchObject({ restored: 0 });
    expect(await watch.run(new Date(later.getTime() + DAY_MS))).toMatchObject({ restored: 0 });

    expect(queue.ids()).toEqual([
      idOf('fixedPriceBelowFloor', 'skufixed1'),
      idOf('fixedPriceRestored', 'skufixed1', later),
    ]);
    expect(state.below.size).toBe(0);
  });

  it('the cost falling back recovers the pack too (the price is recomputed every run)', async () => {
    await watch.run(NOW);
    reads.snapshots = snapshotsOf(snapshot({ costMinor: 800_000_000n }));
    expect(await watch.run(NOW)).toMatchObject({ below: 0, restored: 1 });
  });

  it('a second loss and recovery on the same day are dropped by the job id', async () => {
    await watch.run(NOW);
    reads.skus = [fixedSku({ fixedPriceTiyin: 5_000_000n })];
    await watch.run(NOW);
    reads.skus = [fixedSku()];
    await watch.run(NOW);
    reads.skus = [fixedSku({ fixedPriceTiyin: 5_000_000n })];
    await watch.run(NOW);

    expect(queue.ids()).toEqual([
      idOf('fixedPriceBelowFloor', 'skufixed1'),
      idOf('fixedPriceRestored', 'skufixed1'),
    ]);
  });

  it('no fresh cost or FX rate: nothing is queued and the mark is kept', async () => {
    await watch.run(NOW);
    reads.fx = {};
    expect(await watch.run(NOW)).toEqual({ checked: 1, below: 0, restored: 0, unknown: 1 });
    reads.fx = { TON_UZS: TON_RATE };
    reads.snapshots = new Map();
    expect(await watch.run(NOW)).toMatchObject({ unknown: 1, restored: 0 });

    expect(queue.ids()).toEqual([idOf('fixedPriceBelowFloor', 'skufixed1')]);
    expect(state.below.has('skufixed1')).toBe(true);
  });

  it('a recovery that could not be queued keeps the mark and is retried by the next run', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    await watch.run(NOW);
    reads.skus = [fixedSku({ fixedPriceTiyin: 5_000_000n })];
    queue.failNext = 1;

    expect(await watch.run(NOW)).toMatchObject({ restored: 0 });
    expect(state.below.has('skufixed1')).toBe(true);
    expect(String(error.mock.calls[0]?.[0])).toContain('fixedPriceRestored for pack skufixed1');

    expect(await watch.run(NOW)).toMatchObject({ restored: 1 });
    expect(state.below.size).toBe(0);
    expect(queue.ids()).toContain(idOf('fixedPriceRestored', 'skufixed1'));
  });

  it('a below alert that could not be queued is queued by the next run', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    queue.failNext = 1;
    await watch.run(NOW);
    expect(queue.ids()).toEqual([]);
    await watch.run(NOW);
    expect(queue.ids()).toEqual([idOf('fixedPriceBelowFloor', 'skufixed1')]);
  });

  it('never throws: a failed read is logged and the next run tries again', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    reads.failWith = new Error('connection refused');
    await expect(watch.run(NOW)).resolves.toEqual({
      checked: 0,
      below: 0,
      restored: 0,
      unknown: 0,
    });
    expect(String(error.mock.calls[0]?.[0])).toContain('fixed-price watch failed');
  });

  it('several packs are judged one by one', async () => {
    reads.skus = [
      fixedSku(),
      fixedSku({ id: 'skufixed2', fixedPriceTiyin: 9_000_000n }),
      fixedSku({ id: 'skufixed3', productId: 'prodother1' }),
    ];
    reads.snapshots = snapshotsOf(snapshot(), snapshot({ id: 'snap2', skuId: 'skufixed2' }));
    expect(await watch.run(NOW)).toEqual({ checked: 3, below: 1, restored: 0, unknown: 1 });
    expect(queue.ids()).toEqual([idOf('fixedPriceBelowFloor', 'skufixed1')]);
  });
});
