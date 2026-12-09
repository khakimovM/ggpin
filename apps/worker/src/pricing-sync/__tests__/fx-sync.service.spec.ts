import { Logger } from '@nestjs/common';
import { MAX_CLOCK_SKEW_MS, multiplyRates, parseDerivedFxSource } from '@repo/shared';
import type { FxQuote } from '../fx-sources/fx-source';
import { SimulatedFxSource } from '../fx-sources/simulated-fx.source';
import { FxSyncService } from '../fx-sync.service';
import { FakeFxSource, FakeFxStore, dryRunConfig } from './pricing-fakes';

const quotes = (usdtUzs: string, tonUsdt: string): FxQuote[] => [
  { pair: 'USDT_UZS', rate: usdtUzs },
  { pair: 'TON_USDT', rate: tonUsdt },
];

/** The sync's pinned clock; seeds are placed relative to it. */
const NOW = new Date();
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

describe('FxSyncService', () => {
  let store: FakeFxStore;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    store = new FakeFxStore();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  const service = (source: FakeFxSource | SimulatedFxSource, dryRun = true) =>
    new FxSyncService(dryRunConfig(dryRun), source, store);

  it('writes both sourced rates and the derived TON_UZS naming its two parents', async () => {
    const result = await service(new SimulatedFxSource()).run(NOW);

    expect(result).toEqual({ written: ['USDT_UZS', 'TON_USDT', 'TON_UZS'], skipped: [] });
    const [usdtUzs, tonUsdt, tonUzs] = store.written();
    expect(usdtUzs).toMatchObject({ pair: 'USDT_UZS', rate: '12650', source: 'simulator' });
    expect(tonUsdt).toMatchObject({ pair: 'TON_USDT', rate: '3.2', source: 'simulator' });
    expect(tonUzs).toMatchObject({
      pair: 'TON_UZS',
      rate: '40480',
      source: `derived:${tonUsdt?.id ?? '?'}*${usdtUzs?.id ?? '?'}`,
    });
    // The API's parser reads the parents back in the order the worker wrote them.
    expect(parseDerivedFxSource(tonUzs?.source ?? '')).toEqual([tonUsdt?.id, usdtUzs?.id]);
  });

  describe('stored label follows the simulated flag, not the name', () => {
    it.each(['fake-fx', 'binance', '', 'derived:x*y'])(
      'a simulated source named %p writes source "simulator" on both sourced rows',
      async (name) => {
        const result = await service(new FakeFxSource(quotes('12650', '3.2'), true, name)).run(NOW);

        expect(result.written).toEqual(['USDT_UZS', 'TON_USDT', 'TON_UZS']);
        const sources = store.written().map((row) => row.source);
        expect(sources.slice(0, 2)).toEqual(['simulator', 'simulator']);
        expect(sources[2]).toMatch(/^derived:fx-\d+\*fx-\d+$/);
        expect(error).not.toHaveBeenCalled();
      },
    );

    it('a real source writes its own name', async () => {
      await service(new FakeFxSource(quotes('12650', '3.2'), false, 'exchange-x')).run(NOW);
      expect(
        store
          .written()
          .map((row) => row.source)
          .slice(0, 2),
      ).toEqual(['exchange-x', 'exchange-x']);
    });

    it.each([
      ['simulator', true],
      [' Simulator ', true],
      ['derived:fx-1*fx-2', true],
      ['DERIVED:anything', true],
      ['', true],
      ['   ', true],
    ])(
      'a real source named %p is refused (dry-run=%p): nothing fetched or written, one error',
      async (name, dryRun) => {
        const source = new FakeFxSource(quotes('12650', '3.2'), false, name);
        const result = await service(source, dryRun).run(NOW);

        expect(result).toEqual({ written: [], skipped: ['USDT_UZS', 'TON_USDT'] });
        expect(store.rows).toEqual([]);
        expect(source.fetchCalls).toBe(0);
        expect(error).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('may not be named'));
      },
    );
  });

  describe('jump-guard anchor is bounded in time (MAX_CLOCK_SKEW_MS)', () => {
    it('passes its clock to the store for every sourced pair', async () => {
      await service(new FakeFxSource(quotes('12650', '3.2'))).run(NOW);
      expect(store.latestCalls).toEqual([
        { pair: 'USDT_UZS', now: NOW },
        { pair: 'TON_USDT', now: NOW },
      ]);
    });

    it('a row stamped beyond the skew neither blocks nor anchors a correct rate', async () => {
      store.seed('USDT_UZS', '12650', at(-60_000), 'past');
      store.seed('USDT_UZS', '99999', at(MAX_CLOCK_SKEW_MS + 1), 'future');

      const result = await service(new FakeFxSource(quotes('12700', '3.2'))).run(NOW);

      expect(result.written).toContain('USDT_UZS');
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('future'));
    });

    it('a row stamped within the skew is still the anchor', async () => {
      store.seed('USDT_UZS', '12650', at(-60_000), 'past');
      store.seed('USDT_UZS', '20000', at(MAX_CLOCK_SKEW_MS), 'near-future');

      const result = await service(new FakeFxSource(quotes('12650', '3.2'))).run(NOW);

      expect(result.skipped).toEqual(['USDT_UZS']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('near-future'));
    });
  });

  it('rounds the derived rate UP at the 18th decimal', async () => {
    // 1.000000000000000001 × 0.5 = 0.5000000000000000005 (19 decimals)
    await service(new FakeFxSource(quotes('0.5', '1.000000000000000001'))).run(NOW);

    const derived = store.written().find((row) => row.pair === 'TON_UZS');
    expect(derived?.rate).toBe('0.500000000000000001');
    expect(derived?.rate).toBe(multiplyRates('1.000000000000000001', '0.5', 'up'));
    expect(multiplyRates('1.000000000000000001', '0.5', 'down')).toBe('0.5');
  });

  describe('jump guard (FX_MAX_JUMP_BPS = 1000, 10%)', () => {
    beforeEach(() => {
      store.seed('USDT_UZS', '10000');
      store.seed('TON_USDT', '3.2');
    });

    it.each([
      ['up', '11001'],
      ['down', '8999'],
    ])('blocks a move of just over 10%% %s and then writes no derived rate', async (_dir, rate) => {
      const result = await service(new FakeFxSource(quotes(rate, '3.2'))).run(NOW);

      expect(result).toEqual({ written: ['TON_USDT'], skipped: ['USDT_UZS'] });
      expect(store.written().map((row) => row.pair)).toEqual(['TON_USDT']);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('USDT_UZS'));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('seed-USDT_UZS'));
    });

    it.each([
      ['up', '11000'],
      ['down', '9000'],
    ])('allows a move of exactly 10%% %s', async (_dir, rate) => {
      const result = await service(new FakeFxSource(quotes(rate, '3.2'))).run(NOW);
      expect(result.written).toEqual(['USDT_UZS', 'TON_USDT', 'TON_UZS']);
    });

    it('guards TON_USDT too: a blocked TON_USDT means no TON_UZS', async () => {
      const result = await service(new FakeFxSource(quotes('10000', '3.53'))).run(NOW);

      expect(result).toEqual({ written: ['USDT_UZS'], skipped: ['TON_USDT'] });
      expect(store.written().some((row) => row.pair === 'TON_UZS')).toBe(false);
    });

    it('writes nothing at all when both pairs jump', async () => {
      const result = await service(new FakeFxSource(quotes('20000', '1'))).run(NOW);
      expect(result).toEqual({ written: [], skipped: ['USDT_UZS', 'TON_USDT'] });
      expect(store.written()).toEqual([]);
    });
  });

  describe('FULFILLMENT_DRY_RUN=false (no real source yet)', () => {
    it('writes nothing, never asks the simulator, and logs exactly one error', async () => {
      const source = new FakeFxSource(quotes('12650', '3.2'));
      const result = await service(source, false).run(NOW);

      expect(result.written).toEqual([]);
      expect(store.rows).toEqual([]);
      expect(source.fetchCalls).toBe(0);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('FULFILLMENT_DRY_RUN=false'));
    });

    // K1: with the dry run off ONLY a live source writes (LiveFxSync, every D-35 guard).
    it('a real but non-live source is refused too: nothing fetched or written', async () => {
      const source = new FakeFxSource(quotes('12650', '3.2'), false);
      const result = await service(source, false).run(NOW);
      expect(result.written).toEqual([]);
      expect(source.fetchCalls).toBe(0);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('a non-live FX source'));
    });

    // The cases that used to hit the reserved-name rule with the dry run off (restored): the live
    // gate now refuses them first, with the same outcome — nothing fetched or written, one error.
    // 'live:fake' (SA L2): a non-live source named like a live label is refused as well.
    it.each(['simulator', '   ', 'live:fake'])(
      'a real source named %p is refused with the dry run off: nothing fetched or written, one error',
      async (name) => {
        const source = new FakeFxSource(quotes('12650', '3.2'), false, name);
        const result = await service(source, false).run(NOW);
        expect(result).toEqual({ written: [], skipped: ['USDT_UZS', 'TON_USDT'] });
        expect(store.rows).toEqual([]);
        expect(source.fetchCalls).toBe(0);
        expect(error).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledWith(expect.stringContaining('a non-live FX source'));
      },
    );

    it('a non-live source named live:* is refused in a dry run too (reserved name, SA L2)', async () => {
      const source = new FakeFxSource(quotes('12650', '3.2'), false, 'live:fake');
      expect((await service(source, true).run(NOW)).written).toEqual([]);
      expect(source.fetchCalls).toBe(0);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('may not be named'));
    });
  });

  describe('source answer validation', () => {
    it.each(['0', '0.000', '-1', '1e3', ' 12650', '012650', '1.0000000000000000001', '', 'NaN'])(
      'drops USDT_UZS rate %p and derives nothing',
      async (bad) => {
        const result = await service(new FakeFxSource(quotes(bad, '3.2'))).run(NOW);
        expect(result).toEqual({ written: ['TON_USDT'], skipped: ['USDT_UZS'] });
      },
    );

    it('drops a pair quoted twice and a pair that is missing', async () => {
      const source = new FakeFxSource([
        { pair: 'USDT_UZS', rate: '12650' },
        { pair: 'USDT_UZS', rate: '12651' },
      ]);
      const result = await service(source).run(NOW);
      expect(result).toEqual({ written: [], skipped: ['USDT_UZS', 'TON_USDT'] });
      expect(store.rows).toEqual([]);
    });

    it('drops a quote for a pair the source may not provide (TON_UZS is always derived)', async () => {
      const source = new FakeFxSource([...quotes('12650', '3.2'), { pair: 'TON_UZS', rate: '1' }]);
      await service(source).run(NOW);
      expect(store.written().find((row) => row.pair === 'TON_UZS')?.rate).toBe('40480');
    });
  });
});
