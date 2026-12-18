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
import { TonJumpLimit } from '../ton-jump-limit';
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

  /**
   * Owner anchors 20 minutes ago (past the cost's confirmation margin), then one live FX run:
   * live TON_USDT 1.372, USDT_UZS, derived.
   */
  async function liveRates(): Promise<void> {
    const prisma = h.prisma();
    await h.removeLiveRows();
    const at = new Date((await h.dbNow()).getTime() - 20 * MINUTE);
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

  const raised: string[] = [];
  const costSource = () =>
    new FragmentCostSource(
      {
        starMicroUsd: 15_000n,
        premiumMicroUsd: { 3: 12_000_000n, 6: 16_000_000n, 12: 29_000_000n },
      },
      h.moduleRef().get(LivePriceRepository),
      {
        refused: (s: PriceAlertScope, c: PriceAlertCause) =>
          Promise.resolve(void raised.push(`${s}_${c}`)),
      },
      200,
      h.moduleRef().get(TonJumpLimit),
    );
  const starsProduct = () => ({
    productId: h.fixtures().starsId,
    slug: 'telegram-stars',
    allowCustomQty: true,
    skus: [],
  });
  /** The last snapshot of the Stars cost, as the cost sync writes it (the database stamps it). */
  const snapshot = (costMinor: bigint) =>
    h.prisma().costSnapshot.create({
      data: {
        productId: h.fixtures().starsId,
        adapter: 'FRAGMENT',
        currency: 'TON',
        basisQuantity: 1,
        costMinor,
        source: 'live:fragment-usd:15000',
      },
    });
  // The owner rows of one test are no anchor of the next.
  beforeEach(async () => {
    raised.splice(0);
    await h.prisma().fxRate.deleteMany({ where: { id: { in: h.ours.splice(0) } } });
  });

  it('the Fragment cost is the USD price × the live TON_USDT, guarded by the previous snapshot', async () => {
    await liveRates();
    const prisma = h.prisma();
    const source = costSource();
    const stars = starsProduct();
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
    // +31.2% from the previous snapshot: more than the 25.01% that follows from TON’s 20%, refused.
    const previous = await snapshot(8_500_000n);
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

  // M-1 (2026-12-17): the owner confirms a TON move above the limit. The snapshot computed from the
  // rate it replaced must not stop Stars and Premium for up to 24 h.
  it.each(['0.56', '1.01'])(
    'TON 0.75 -> %s: the cost is refused, and written once the owner has confirmed the rate',
    async (rate) => {
      await h.removeLiveRows();
      const prisma = h.prisma();
      const source = costSource();
      const stars = starsProduct();
      let at = (await h.dbNow()).getTime() - 20 * MINUTE;
      const row = async (
        pair: 'TON_USDT' | 'USDT_UZS' | 'TON_UZS',
        value: string,
        label: string,
      ) => {
        const data = { pair, rate: value, source: label, createdAt: new Date((at += SECOND)) };
        const created = await prisma.fxRate.create({ data });
        h.ours.push(created.id);
        return created;
      };
      const usdt = await row('USDT_UZS', '12200', MANUAL_FX_SOURCE);
      /** TON at `value` with its derived TON_UZS; `label` manual is the owner's fx:set. */
      const tonAt = async (value: string, label: string) => {
        const ton = await row('TON_USDT', value, label);
        const derived = derivedFxSource(ton.id, usdt.id);
        await row('TON_UZS', multiplyRates(value, '12200', 'up'), derived);
      };
      await tonAt('0.75', MANUAL_FX_SOURCE);
      const [before] = await source.costs(stars);
      if (before === undefined) throw new Error('no cost at 0.75');
      const old = await snapshot(before.costMinor); // stamped by the database: now

      // The live rate moved without a confirmation: the cost at the new rate is a JUMP.
      const live = await prisma.fxRate.create({
        data: { pair: 'TON_USDT', rate, source: LIVE_FX_SOURCES.TON_USDT },
      });
      at = live.createdAt.getTime();
      await row('TON_UZS', multiplyRates(rate, '12200', 'up'), derivedFxSource(live.id, usdt.id));
      expect(await source.costs(stars)).toEqual([]);
      expect(raised).toEqual(['COST_JUMP']);

      await tonAt(rate, MANUAL_FX_SOURCE);
      const [after] = await source.costs(stars);
      expect(after?.costMinor).toBeGreaterThan(0n);
      expect(raised).toEqual(['COST_JUMP']);
      await prisma.costSnapshot.delete({ where: { id: old.id } });
    },
  );

  it('the stored limit reaches the sync: TON 25% up is refused at 20%, written at 30%', async () => {
    await liveRates(); // live TON_USDT 1.372, owner anchors 1.36
    const prisma = h.prisma();
    const limit = h.moduleRef().get(TonJumpLimit);
    expect(await limit.current()).toBe(2000);
    const source = costSource();
    const previous = await snapshot(8_500_000n); // +31.2% to today's cost
    expect(await source.costs(starsProduct())).toEqual([]);
    const audit = await prisma.auditLog.create({
      data: {
        actorType: 'SYSTEM',
        action: 'FX_JUMP_LIMIT',
        targetType: 'FxJumpLimit',
        targetId: 'e2e-worker-limit',
        after: { maxJumpBps: 3000 },
        reason: 'worker e2e',
      },
    });
    await prisma.fxJumpLimit.create({ data: { id: audit.id, maxJumpBps: 3000 } });
    try {
      expect(await limit.current()).toBe(3000);
      expect(await source.costs(starsProduct())).toHaveLength(1);
    } finally {
      await prisma.fxJumpLimit.delete({ where: { id: audit.id } });
      await prisma.costSnapshot.delete({ where: { id: previous.id } });
    }
  });
});
