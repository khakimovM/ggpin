import { Logger } from '@nestjs/common';
import {
  convertPairForCost,
  higherRate,
  rateMovedMoreThan,
  type FxPair,
  type PriceAlertCause,
  type PriceAlertScope,
} from '@repo/shared';
import type { CostProduct } from '../../../pricing-sync/cost-sources/cost-source';
import type { LiveCostReads, StoredCost } from '../../../pricing-sync/live-price.repository';
import type { StoredFxRate } from '../../../pricing-sync/pricing-sync.repository';
import { FRAGMENT_COST_CONFIRM_MARGIN_MS, FragmentCostSource } from '../fragment-cost.source';

// K2 variant B: the configured USD price, raised by the divergence margin (CR2), over the freshest
// live or owner TON_USDT (CR3), guarded per D-35 (f). Synthetic ids.
const NOW = new Date('2026-12-08T07:00:00.000Z');
const DIVERGENCE_BPS = 200;
const PRICES = {
  starMicroUsd: 15_000n,
  premiumMicroUsd: { 3: 12_000_000n, 6: 16_000_000n, 12: 29_000_000n },
};

class Reads implements LiveCostReads {
  fx: StoredFxRate | null = { id: 'fx1', pair: 'TON_USDT', rate: '3.2', createdAt: NOW };
  previous = new Map<string, StoredCost>();
  readonly fxQueries: { since: Date; until: Date }[] = [];
  /** The owner's newest TON_USDT row. */
  manual: StoredFxRate | null = null;
  latestManual(_pair: FxPair, since: Date): Promise<StoredFxRate | null> {
    const { manual } = this;
    return Promise.resolve(manual !== null && manual.createdAt >= since ? manual : null);
  }

  dbNow(): Promise<Date> {
    return Promise.resolve(NOW);
  }
  latestCostTonUsdt(since: Date, until: Date): Promise<StoredFxRate | null> {
    this.fxQueries.push({ since, until });
    return Promise.resolve(this.fx);
  }
  previousCost(
    productId: string,
    skuId: string | null,
    source: string,
    since: Date,
  ): Promise<StoredCost | null> {
    const row = this.previous.get(`${productId}/${skuId ?? '-'}/${source}`) ?? null;
    return Promise.resolve(row !== null && row.createdAt >= since ? row : null);
  }
}

class Alerts {
  readonly raised: string[] = [];
  refused(scope: PriceAlertScope, cause: PriceAlertCause): Promise<void> {
    this.raised.push(`${scope}_${cause}`);
    return Promise.resolve();
  }
}

const stars: CostProduct = {
  productId: 'pstars',
  slug: 'telegram-stars',
  allowCustomQty: true,
  skus: [{ id: 's50', quantity: 50, supplierSku: null }],
};
const premium: CostProduct = {
  productId: 'pprem',
  slug: 'telegram-premium',
  allowCustomQty: false,
  skus: [
    { id: 'm3', quantity: 3, supplierSku: null },
    { id: 'm6', quantity: 6, supplierSku: null },
    { id: 'm12', quantity: 12, supplierSku: null },
    { id: 'm1', quantity: 1, supplierSku: null },
  ],
};
const ton = (rate: string): StoredFxRate => ({
  id: `fx-${rate}`,
  pair: 'TON_USDT',
  rate,
  createdAt: NOW,
});

describe('FragmentCostSource (K2, D-35 (f), D-68 (9))', () => {
  let reads: Reads;
  let alerts: Alerts;
  let source: FragmentCostSource;
  let tonBps: number;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    reads = new Reads();
    alerts = new Alerts();
    tonBps = 2000;
    const limit = { current: () => Promise.resolve(tonBps) };
    source = new FragmentCostSource(PRICES, reads, alerts, DIVERGENCE_BPS, limit);
  });
  afterEach(() => jest.restoreAllMocks());

  it('is a live, non-simulated FRAGMENT source whose name is not a live label', () => {
    expect(source).toMatchObject({
      adapter: 'FRAGMENT',
      name: 'fragment-usd',
      simulated: false,
      live: true,
    });
  });

  it('prices one Star: USD × (1 + divergence), over TON_USDT, rounded UP to the nanoTON', async () => {
    // 15 000 × 1.02 = 15 300 µUSD; / 3.2 = 4 781.25 µTON exactly.
    expect(await source.costs(stars)).toEqual([
      {
        skuId: null,
        basisQuantity: 1,
        currency: 'TON',
        costMinor: 4_781_250n,
        source: 'live:fragment-usd:15000',
      },
    ]);
    reads.fx = ton('3.3'); // 15 300 / 3.3 = 4 636.3636… µTON, rounded up
    expect((await source.costs(stars))[0]?.costMinor).toBe(4_636_364n);
    expect(reads.fxQueries[0]).toEqual({
      since: new Date(NOW.getTime() - 1_800_000),
      until: new Date(NOW.getTime() + 60_000),
    });
  });

  it('CR2: never below the cost at the cheaper TON source, for any agreeing pair', async () => {
    const pairs: [string, string][] = [
      ['3.2', '3.264'], // exactly 2% apart
      ['3.2', '3.2639999'],
      ['1.37107', '1.372'],
      ['5.0001', '4.9021'], // 1.9991% above the lower one
      ['2.5', '2.5'],
    ];
    for (const [a, b] of pairs) {
      const stored = higherRate('TON_USDT', a, b);
      const cheaper = stored === a ? b : a;
      // The live source's rule: measured from the lower rate (live-fx.source.ts).
      expect(rateMovedMoreThan('TON_USDT', cheaper, stored, DIVERGENCE_BPS)).toBe(false);
      reads.fx = ton(stored);
      const lines = [...(await source.costs(stars)), ...(await source.costs(premium))];
      const usd = [PRICES.starMicroUsd, ...Object.values(PRICES.premiumMicroUsd)];
      expect(lines).toHaveLength(4);
      lines.forEach((line, i) => {
        const atCheaper = convertPairForCost({
          amount: usd[i] ?? 0n,
          pair: 'TON_USDT',
          from: 'USDT',
          rate: cheaper,
        });
        expect(line.costMinor).toBeGreaterThanOrEqual(atCheaper);
      });
    }
  });

  it('prices each 3/6/12-month Premium pack and nothing else', async () => {
    expect((await source.costs(premium)).map((l) => [l.skuId, l.costMinor, l.source])).toEqual([
      ['m3', 3_825_000_000n, 'live:fragment-usd:12000000'],
      ['m6', 5_100_000_000n, 'live:fragment-usd:16000000'],
      ['m12', 9_243_750_000n, 'live:fragment-usd:29000000'],
    ]);
  });

  it('D-68 (9): by slug only — another slug, or a slug with the wrong shape, gets nothing', async () => {
    expect(await source.costs({ ...stars, slug: 'telegram-stars-2' })).toEqual([]);
    expect(await source.costs({ ...premium, slug: 'premium' })).toEqual([]);
    expect(await source.costs({ ...stars, allowCustomQty: false })).toEqual([]);
    expect(await source.costs({ ...premium, allowCustomQty: true })).toEqual([]);
    expect(alerts.raised).toEqual([]);
  });

  it('no fresh live or owner TON_USDT: nothing priced, NOFX alert', async () => {
    reads.fx = null;
    expect(await source.costs(stars)).toEqual([]);
    expect(alerts.raised).toEqual(['COST_NOFX']);
  });

  it('a cost outside its product bounds is refused (BOUNDS), the other packs are not', async () => {
    reads.fx = ton('0.15'); // 81.6 / 108.8 / 197.2 TON
    const lines = await source.costs(premium);
    expect(lines.map((l) => l.skuId)).toEqual(['m12']);
    expect(alerts.raised).toEqual(['COST_BOUNDS', 'COST_BOUNDS']);
  });

  it('more than 25.01% (TON at 20%) from the previous snapshot of the same label is refused (JUMP)', async () => {
    const label = 'live:fragment-usd:15000';
    reads.previous.set(`pstars/-/${label}`, { id: 'c1', costMinor: 3_800_000n, createdAt: NOW });
    expect(await source.costs(stars)).toEqual([]); // 4 781 250 is +25.8%
    expect(alerts.raised).toEqual(['COST_JUMP']);
    reads.previous.set(`pstars/-/${label}`, { id: 'c2', costMinor: 4_400_000n, createdAt: NOW });
    expect(await source.costs(stars)).toHaveLength(1); // +8.7%
  });

  it('CR item 3: a legal 20% TON_USDT drop (+25% cost) is no JUMP; a 20.3% drop is', async () => {
    const label = 'live:fragment-usd:15000';
    // 4 781 250 nanoTON at TON_USDT 3.2.
    reads.previous.set(`pstars/-/${label}`, { id: 'c1', costMinor: 4_781_250n, createdAt: NOW });
    reads.fx = ton('2.56'); // −20%: 5 976 563, +25%
    expect((await source.costs(stars))[0]?.costMinor).toBe(5_976_563n);
    reads.fx = ton('2.55'); // −20.3%: +25.5%
    expect(await source.costs(stars)).toEqual([]);
    expect(alerts.raised).toEqual(['COST_JUMP']);
  });

  it('the limit follows the owner’s TON limit: at 30% a TON drop of 30% passes, at 5% a drop of 8% does not', async () => {
    const previous = { id: 'c1', costMinor: 4_781_250n, createdAt: NOW };
    reads.previous.set('pstars/-/live:fragment-usd:15000', previous);
    reads.fx = ton('2.24'); // −30%: +42.9%
    expect(await source.costs(stars)).toEqual([]);
    tonBps = 3000;
    expect(await source.costs(stars)).toHaveLength(1);
    reads.fx = ton('2.944'); // −8%: +8.7%
    expect(await source.costs(stars)).toHaveLength(1);
    tonBps = 500;
    expect(await source.costs(stars)).toEqual([]);
    expect(alerts.raised).toEqual(['COST_JUMP', 'COST_JUMP']);
  });

  it.each(['0.56', '1.01'])(
    'M-1: TON 0.75 -> %s is refused until the owner confirms the rate, then the cost is written',
    async (rate) => {
      const hour = 3_600_000;
      const before = new Date(NOW.getTime() - 2 * hour);
      reads.fx = ton('0.75');
      const [old] = await source.costs(stars);
      const label = 'pstars/-/live:fragment-usd:15000';
      reads.previous.set(label, { id: 'c1', costMinor: old?.costMinor ?? 0n, createdAt: before });
      reads.fx = ton(rate);
      expect(await source.costs(stars)).toEqual([]);
      expect(alerts.raised).toEqual(['COST_JUMP']);

      // An older confirmation than the snapshot explains nothing.
      reads.manual = { ...ton('0.75'), createdAt: new Date(NOW.getTime() - 3 * hour) };
      expect(await source.costs(stars)).toEqual([]);
      reads.manual = { ...ton(rate), createdAt: new Date(NOW.getTime() - hour) };
      const [fresh] = await source.costs(stars);
      expect(fresh).toBeDefined();
      // The first snapshot after it is the next reference, and the bounds never went away.
      reads.previous.set(label, { id: 'c2', costMinor: fresh?.costMinor ?? 0n, createdAt: NOW });
      reads.fx = ton('0.75');
      expect(await source.costs(stars)).toEqual([]);
      reads.manual = { ...ton('0.15'), createdAt: NOW };
      reads.previous.clear();
      reads.fx = ton('0.15');
      expect(await source.costs(stars)).toEqual([]);
      expect(alerts.raised.at(-1)).toBe('COST_BOUNDS');
    },
  );

  it('L-2: a snapshot of the run that overlapped the confirmation is no reference; the next one is', async () => {
    const label = 'pstars/-/live:fragment-usd:15000';
    const margin = FRAGMENT_COST_CONFIRM_MARGIN_MS;
    const confirmed = NOW.getTime() - 2 * margin;
    reads.manual = { ...ton('0.56'), createdAt: new Date(confirmed) };
    reads.fx = ton('0.56');
    // Computed at 0.75, written by the database just after the owner's row.
    const stale = { id: 'c1', costMinor: 20_400_000n };
    reads.previous.set(label, { ...stale, createdAt: new Date(confirmed + margin - 1) });
    expect(await source.costs(stars)).toHaveLength(1);
    expect(alerts.raised).toEqual([]);
    reads.previous.set(label, { ...stale, createdAt: new Date(confirmed + margin) });
    expect(await source.costs(stars)).toEqual([]);
    expect(alerts.raised).toEqual(['COST_JUMP']);
  });

  it('a changed USD price is a new class: the old snapshot is no reference', async () => {
    reads.previous.set('pstars/-/live:fragment-usd:10000', {
      id: 'c1',
      costMinor: 3_125_000n,
      createdAt: NOW,
    });
    expect(await source.costs(stars)).toHaveLength(1);
    expect(alerts.raised).toEqual([]);
  });
});
