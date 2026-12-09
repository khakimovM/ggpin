import {
  LIVE_FX_SOURCES,
  MANUAL_FX_SOURCE,
  derivedFxSource,
  multiplyRates,
  type PriceAlertCause,
  type PriceAlertScope,
} from '@repo/shared';
import { FragmentCostSource } from '../../adapters/fragment/fragment-cost.source';
import { FxSyncService } from '../fx-sync.service';
import { LivePriceRepository } from '../live-price.repository';
import { useLivePriceE2e } from './live-price-e2e-harness';

// K2 on the real ggpin_test Postgres (split from live-price-sync.e2e-spec.ts, delta CR 2): the
// Fragment cost is the configured USD price over the TON_USDT parent of the newest trusted derived
// TON_UZS. Every row this file dates itself is dated on the DATABASE clock (dbNow): the live rows
// are stamped by the k1_live_price_db_clock trigger, and a row dated by this host's clock (behind
// the database's) would lose "newest" to them and make the test flaky.
const MINUTE = 60_000;
const SECOND = 1_000;

describe('live Fragment cost on the real database (K2)', () => {
  const h = useLivePriceE2e();

  /** Owner anchors a minute ago, then one live FX run: live TON_USDT 1.372, USDT_UZS, derived. */
  async function liveRates(): Promise<void> {
    const prisma = h.prisma();
    await h.removeLiveRows();
    const at = new Date((await h.dbNow()).getTime() - MINUTE);
    const ton = await prisma.fxRate.create({
      data: { pair: 'TON_USDT', rate: '1.36', source: MANUAL_FX_SOURCE, createdAt: at },
    });
    const usdt = await prisma.fxRate.create({
      data: { pair: 'USDT_UZS', rate: '12200', source: MANUAL_FX_SOURCE, createdAt: at },
    });
    const derived = await prisma.fxRate.create({
      data: {
        pair: 'TON_UZS',
        rate: multiplyRates('1.36', '12200', 'up'),
        source: derivedFxSource(ton.id, usdt.id),
        createdAt: at,
      },
    });
    h.ours.push(ton.id, usdt.id, derived.id);
    const result = await h.moduleRef().get(FxSyncService).run(new Date());
    expect(result).toEqual({ written: ['USDT_UZS', 'TON_USDT', 'TON_UZS'], skipped: [] });
  }

  it('the Fragment cost is the USD price × the live TON_USDT, guarded by the previous snapshot', async () => {
    await liveRates();
    const prisma = h.prisma();
    const raised: string[] = [];
    const alerts = {
      refused: (s: PriceAlertScope, c: PriceAlertCause) =>
        Promise.resolve(void raised.push(`${s}_${c}`)),
    };
    const source = new FragmentCostSource(
      {
        starMicroUsd: 15_000n,
        premiumMicroUsd: { 3: 12_000_000n, 6: 16_000_000n, 12: 29_000_000n },
      },
      h.moduleRef().get(LivePriceRepository),
      alerts,
      200,
    );
    const stars = {
      productId: h.fixtures().starsId,
      slug: 'telegram-stars',
      allowCustomQty: true,
      skus: [],
    };
    // 0.015 × 1.02 / 1.372 TON = 11 151.6034… µTON, rounded up to the nanoTON (CR2 margin).
    expect(await source.costs(stars)).toEqual([
      {
        skuId: null,
        basisQuantity: 1,
        currency: 'TON',
        costMinor: 11_151_604n,
        source: 'live:fragment-usd:15000',
      },
    ]);
    // +23.9% from the previous snapshot: more than COST_MAX_JUMP_BPS (1112), refused.
    const previous = await prisma.costSnapshot.create({
      data: {
        productId: h.fixtures().starsId,
        adapter: 'FRAGMENT',
        currency: 'TON',
        basisQuantity: 1,
        costMinor: 9_000_000n,
        source: 'live:fragment-usd:15000',
      },
    });
    expect(await source.costs(stars)).toEqual([]);
    expect(raised).toEqual(['COST_JUMP']);
    await prisma.costSnapshot.delete({ where: { id: previous.id } });

    // SA L-a: the cost's TON_USDT is the parent of the newest trusted derived TON_UZS. A lone
    // manual TON_USDT without its derived row changes nothing.
    const liveUsdt = await prisma.fxRate.findFirstOrThrow({
      where: { pair: 'USDT_UZS', source: LIVE_FX_SOURCES.USDT_UZS },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const now = (await h.dbNow()).getTime();
    const owner = await prisma.fxRate.create({
      data: { pair: 'TON_USDT', rate: '1.5', source: MANUAL_FX_SOURCE, createdAt: new Date(now) },
    });
    h.ours.push(owner.id);
    expect((await source.costs(stars))[0]?.costMinor).toBe(11_151_604n);
    // CR3 through decision 1c: fx:set TON_USDT writes the derived row (manual × live USDT_UZS),
    // stamped on the database clock like fx:set itself (delta CR 1): 1 s ahead, inside the skew.
    const ownerDerived = await prisma.fxRate.create({
      data: {
        pair: 'TON_UZS',
        rate: multiplyRates('1.5', liveUsdt.rate, 'up'),
        source: derivedFxSource(owner.id, liveUsdt.id),
        createdAt: new Date(now + SECOND),
      },
    });
    h.ours.push(ownerDerived.id);
    expect((await source.costs(stars))[0]?.costMinor).toBe(10_200_000n); // 15 300 / 1.5 µTON
    // A NEWER derived row with an untrusted parent is never read.
    const other = await prisma.fxRate.create({
      data: { pair: 'TON_USDT', rate: '9', source: 'e2e-fixture', createdAt: new Date(now) },
    });
    const otherDerived = await prisma.fxRate.create({
      data: {
        pair: 'TON_UZS',
        rate: '99',
        source: derivedFxSource(other.id, liveUsdt.id),
        createdAt: new Date(now + 2 * SECOND),
      },
    });
    h.ours.push(otherDerived.id, other.id);
    expect((await source.costs(stars))[0]?.costMinor).toBe(10_200_000n);
  });
});
