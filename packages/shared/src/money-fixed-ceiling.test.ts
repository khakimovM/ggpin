import { describe, expect, it } from 'vitest';
import { convertPairForCost } from './money';
import {
  COST_FX_PAIR,
  fixedPriceReserveTiyin,
  maxCostFor,
  resolveSkuPrice,
  type CostCurrency,
  type ResolveSkuPriceInput,
} from './money-pricing';

// SA L-4 (D-87): the cost ceiling of a FIXED price also keeps the worst-case rewards and the TON
// fee covered. Whatever the real cost turns out to be up to the stored ceiling (the tolerance lets
// it drift 300 bps above the quote), the price still pays rewards, fee and minimum margin.

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const RATES: Record<CostCurrency, readonly string[]> = {
  TON: ['63000', '40000.123456789', '0.5', '123456.000000001'],
  USDT: ['12600.5', '9000', '1', '12599.999999'],
};

describe('maxCostFor with a fixed price (SA L-4)', () => {
  it('the fee and rewards bind the ceiling of a fixed price sold exactly at its floor', () => {
    // 0.0125 TON at 40 000 = 50 000 tiyin; floor = (50 000 + 200 000 fee) / 0.95 -> 263 200 so'm.
    const input: ResolveSkuPriceInput = {
      costMinor: 12_500_000n,
      costCurrency: 'TON',
      rate: '40000',
      markupBps: 0,
      minMarginTiyin: 0n,
      fixedPriceTiyin: 263_200n,
      packQuantity: 1,
      quantity: 1,
    };
    const { priceTiyin, belowFloor } = resolveSkuPrice(input);
    expect(belowFloor).toBe(false);
    const reserve = fixedPriceReserveTiyin(priceTiyin, 'TON', '40000');
    expect(reserve).toBe(13_160n + 200_000n);
    const base = { ...input, priceTiyin, discountTiyin: 0n, toleranceBps: 300 };
    // Without the reserve the 300 bps tolerance would bind (12 875 000); with it, the margin does:
    // (263 200 − 213 160) tiyin = 50 040 tiyin -> 12 510 000 nano.
    expect(maxCostFor(base)).toBe(12_875_000n);
    expect(maxCostFor({ ...base, reserveTiyin: reserve })).toBe(12_510_000n);
  });

  it('a formula price is unchanged: no reserve is the same as reserve 0', () => {
    const base = {
      costMinor: 1_000_000n,
      costCurrency: 'USDT' as const,
      rate: '12600',
      priceTiyin: 1_500_000n,
      discountTiyin: 0n,
      minMarginTiyin: 10_000n,
      toleranceBps: 300,
    };
    expect(maxCostFor({ ...base, reserveTiyin: 0n })).toBe(maxCostFor(base));
  });

  it('property: a fixed price not below its floor covers rewards, fee and margin at any cost up to the ceiling', () => {
    const random = prng(4);
    const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
    let checked = 0;
    for (let run = 0; run < 4000; run += 1) {
      const costCurrency: CostCurrency = random() < 0.5 ? 'TON' : 'USDT';
      const rates = RATES[costCurrency];
      const input: ResolveSkuPriceInput = {
        costMinor: BigInt(int(1, costCurrency === 'TON' ? 50_000_000_000 : 5_000_000_000)),
        costCurrency,
        rate: rates[int(0, rates.length - 1)] ?? '1',
        markupBps: int(0, 10_000),
        minMarginTiyin: BigInt(int(0, 5_000_000)),
        fixedPriceTiyin: BigInt(int(1, 100_000_000)) * 100n,
        packQuantity: 1,
        quantity: 1,
      };
      const resolved = resolveSkuPrice(input);
      if (resolved.belowFloor) continue;
      checked += 1;
      const reserve = fixedPriceReserveTiyin(resolved.priceTiyin, costCurrency, input.rate);
      const ceiling = maxCostFor({
        ...input,
        priceTiyin: resolved.priceTiyin,
        discountTiyin: 0n,
        toleranceBps: random() < 0.5 ? 300 : int(0, 10_000),
        reserveTiyin: reserve,
      });
      // Never below the quoted cost: a sellable fixed price always becomes a quote.
      expect(ceiling).toBeGreaterThanOrEqual(input.costMinor);
      // The worst cost allowed (the ceiling itself; a lower one only leaves more), converted to
      // tiyin rounding UP (what we pay), still leaves rewards, fee and margin.
      const paidAtCeiling = convertPairForCost({
        amount: ceiling,
        pair: COST_FX_PAIR[costCurrency],
        from: costCurrency,
        rate: input.rate,
      });
      expect(resolved.priceTiyin - reserve - input.minMarginTiyin).toBeGreaterThanOrEqual(
        paidAtCeiling,
      );
    }
    expect(checked).toBeGreaterThan(200);
  }, 60_000);
});
