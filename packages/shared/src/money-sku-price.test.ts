import { describe, expect, it } from 'vitest';
import { MoneyError, roundUpToSom } from './money';
import {
  fixedPriceFeeTiyin,
  fixedPriceRewardReserveTiyin,
  maxCostFor,
  priceFromCost,
  pricePreview,
  resolveSkuPrice,
  skuPricePreview,
  type CostCurrency,
  type ResolveSkuPriceInput,
} from './money-pricing';

// D-87 + SA M-1: the owner's fixed package price. 1 USDT at USDT_UZS 9 000 costs 900 000 tiyin; a
// USDT supplier has no TON fee; with a minimum margin of 50 000 the sale must keep 950 000 after
// the worst-case rewards (5 % of the price), so the floor is 950 000 / 0.95 = 1 000 000 exactly.
const base: ResolveSkuPriceInput = {
  costMinor: 1_000_000n,
  costCurrency: 'USDT',
  rate: '9000',
  markupBps: 1500,
  minMarginTiyin: 50_000n,
  fixedPriceTiyin: null,
  packQuantity: 50,
  quantity: 50,
};

describe('resolveSkuPrice', () => {
  it('no fixed price: the formula, never held to the fixed-price floor', () => {
    const formula = priceFromCost(base);
    expect(resolveSkuPrice(base)).toEqual({
      costTiyin: 900_000n,
      formulaPriceTiyin: formula.priceTiyin,
      priceTiyin: formula.priceTiyin,
      source: 'FORMULA',
      floorTiyin: 1_000_000n,
      belowFloor: false,
    });
    expect(formula.priceTiyin).toBe(1_035_000n);
    // Markup 0: the formula asks cost + margin (950 000), under the fixed floor, and still sells.
    const lean = resolveSkuPrice({ ...base, markupBps: 0 });
    expect([lean.priceTiyin, lean.floorTiyin, lean.belowFloor]).toEqual([
      950_000n,
      1_000_000n,
      false,
    ]);
  });

  it('a fixed price sells its own package as is; the formula is still reported', () => {
    expect(resolveSkuPrice({ ...base, fixedPriceTiyin: 1_200_000n })).toEqual({
      costTiyin: 900_000n,
      formulaPriceTiyin: 1_035_000n,
      priceTiyin: 1_200_000n,
      source: 'FIXED',
      floorTiyin: 1_000_000n,
      belowFloor: false,
    });
  });

  it('a fixed price exactly at the floor is allowed; 1 tiyin of margin more is refused', () => {
    // 1 000 000 − 50 000 (rewards) − 0 (fee) − 50 000 (margin) = 900 000 = the cost, exactly.
    expect(resolveSkuPrice({ ...base, fixedPriceTiyin: 1_000_000n }).belowFloor).toBe(false);
    expect(fixedPriceRewardReserveTiyin(1_000_000n)).toBe(50_000n);
    const short = resolveSkuPrice({
      ...base,
      fixedPriceTiyin: 1_000_000n,
      minMarginTiyin: 50_001n,
    });
    expect(short).toMatchObject({
      priceTiyin: 1_000_000n,
      floorTiyin: 1_000_002n, // ceil(950 001 / 0.95)
      belowFloor: true,
    });
    // Cost + margin alone (950 000) is not enough any more: the rewards are not covered.
    expect(resolveSkuPrice({ ...base, fixedPriceTiyin: 950_000n }).belowFloor).toBe(true);
    // A fixed price under the cost itself is below the floor too (no margin at all).
    expect(resolveSkuPrice({ ...base, fixedPriceTiyin: 800_000n }).belowFloor).toBe(true);
  });

  it('a TON cost carries the network fee of one payout (0.05 TON at the order’s rate)', () => {
    // 0.0125 TON at 40 000 = 50 000 tiyin; fee 0.05 TON = 200 000 tiyin; floor 250 000 / 0.95.
    const ton = {
      ...base,
      costMinor: 12_500_000n,
      costCurrency: 'TON' as const,
      rate: '40000',
      minMarginTiyin: 0n,
    };
    expect(fixedPriceFeeTiyin('TON', '40000')).toBe(200_000n);
    expect(fixedPriceFeeTiyin('USDT', '12600')).toBe(0n);
    expect(resolveSkuPrice({ ...ton, fixedPriceTiyin: 263_200n })).toMatchObject({
      costTiyin: 50_000n,
      floorTiyin: 263_158n,
      belowFloor: false,
    });
    expect(resolveSkuPrice({ ...ton, fixedPriceTiyin: 263_100n }).belowFloor).toBe(true);
  });

  it('a typed quantity scales the fixed price of its package, rounded UP to a whole so‘m', () => {
    const fixed = { ...base, fixedPriceTiyin: 1_500_000n }; // 15 000 so'm for 50
    // 77 / 50 x 15 000 = 23 100 so'm exactly
    expect(resolveSkuPrice({ ...fixed, quantity: 77 }).priceTiyin).toBe(2_310_000n);
    // 7 / 3 x 1 000 = 2 333.33... -> 2 334 so'm
    const odd = { ...base, fixedPriceTiyin: 100_000n, packQuantity: 3, quantity: 7 };
    expect(resolveSkuPrice({ ...odd, minMarginTiyin: 0n, costMinor: 1n }).priceTiyin).toBe(
      233_400n,
    );
  });

  it('refuses a fixed price that is not a positive whole so‘m (fail closed: MoneyError)', () => {
    for (const fixedPriceTiyin of [0n, -100n, 150n, 99n]) {
      expect(() => resolveSkuPrice({ ...base, fixedPriceTiyin })).toThrow(MoneyError);
    }
    expect(() =>
      resolveSkuPrice({ ...base, fixedPriceTiyin: 100n, packQuantity: 0, quantity: 1 }),
    ).toThrow(MoneyError);
  });
});

describe('skuPricePreview / pricePreview', () => {
  it('reports the margin of the price in effect', () => {
    const preview = skuPricePreview({ ...base, fixedPriceTiyin: 950_000n });
    // The margin covers minMarginTiyin, but not the rewards on top: not sold.
    expect(preview).toMatchObject({
      priceTiyin: 950_000n,
      marginTiyin: 50_000n,
      belowMinMargin: false,
      belowFloor: true,
      source: 'FIXED',
    });
  });

  it('pricePreview stays the formula-only preview', () => {
    const { fixedPriceTiyin: _f, packQuantity: _p, quantity: _q, ...formulaInput } = base;
    expect(pricePreview(formulaInput)).toEqual({
      costTiyin: 900_000n,
      priceTiyin: 1_035_000n,
      marginTiyin: 135_000n,
      belowMinMargin: false,
    });
  });
});

// A small deterministic PRNG (mulberry32): the property runs are reproducible, no new dependency.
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

describe('property: a price that is not below the floor always has a cost ceiling', () => {
  const random = prng(87);
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const big = (max: number) => BigInt(int(1, max));
  const RATES: Record<CostCurrency, readonly string[]> = {
    TON: ['63000', '40000.123456789', '0.5', '123456.000000001'],
    USDT: ['12600.5', '9000', '1', '12599.999999'],
  };

  it('holds over 5 000 random inputs, and both ends of the floor behave', () => {
    let notBelow = 0;
    for (let run = 0; run < 5000; run += 1) {
      const costCurrency: CostCurrency = random() < 0.5 ? 'TON' : 'USDT';
      const rates = RATES[costCurrency];
      const packQuantity = int(1, 5000);
      const input: ResolveSkuPriceInput = {
        costMinor: big(costCurrency === 'TON' ? 50_000_000_000 : 5_000_000_000),
        costCurrency,
        rate: rates[int(0, rates.length - 1)] ?? '1',
        markupBps: int(0, 10_000),
        minMarginTiyin: BigInt(int(0, 5_000_000)),
        fixedPriceTiyin: random() < 0.2 ? null : big(100_000_000) * 100n,
        packQuantity,
        quantity: random() < 0.5 ? packQuantity : int(packQuantity, packQuantity * 3),
      };
      const resolved = resolveSkuPrice(input);
      expect(resolved.priceTiyin % 100n).toBe(0n);
      const fee = fixedPriceFeeTiyin(costCurrency, input.rate);
      const kept = (price: bigint) =>
        price - fixedPriceRewardReserveTiyin(price) - fee - input.minMarginTiyin;
      // The floor is the least price that keeps the cost after rewards, fee and margin.
      expect(kept(resolved.floorTiyin)).toBeGreaterThanOrEqual(resolved.costTiyin);
      expect(kept(resolved.floorTiyin - 1n)).toBeLessThan(resolved.costTiyin);
      if (resolved.source === 'FORMULA') {
        expect(resolved.belowFloor).toBe(false);
        continue;
      }
      expect(resolved.belowFloor).toBe(resolved.priceTiyin < resolved.floorTiyin);
      if (resolved.belowFloor) continue;
      notBelow += 1;
      // SA M-1: a FIXED price that sells keeps the cost after the worst-case rewards and fee.
      expect(kept(resolved.priceTiyin)).toBeGreaterThanOrEqual(resolved.costTiyin);
      const ceiling = maxCostFor({
        ...input,
        priceTiyin: resolved.priceTiyin,
        discountTiyin: 0n,
        toleranceBps: int(0, 10_000),
      });
      expect(ceiling).toBeGreaterThanOrEqual(input.costMinor);
    }
    expect(notBelow).toBeGreaterThan(250);
  }, 60_000);

  it('a fixed price set to the floor (rounded up to so‘m) is never refused', () => {
    for (let run = 0; run < 2000; run += 1) {
      const input: ResolveSkuPriceInput = {
        ...base,
        costMinor: big(5_000_000_000),
        rate: RATES.USDT[int(0, RATES.USDT.length - 1)] ?? '1',
        minMarginTiyin: BigInt(int(0, 5_000_000)),
      };
      const { floorTiyin } = resolveSkuPrice(input);
      const atFloor = resolveSkuPrice({ ...input, fixedPriceTiyin: roundUpToSom(floorTiyin) });
      expect(atFloor.belowFloor).toBe(false);
      expect(() =>
        maxCostFor({
          ...input,
          priceTiyin: atFloor.priceTiyin,
          discountTiyin: 0n,
          toleranceBps: 0,
        }),
      ).not.toThrow();
      // One whole so'm under a floor that is itself a whole so'm is refused.
      if (floorTiyin % 100n === 0n && floorTiyin > 100n) {
        const under = resolveSkuPrice({ ...input, fixedPriceTiyin: floorTiyin - 100n });
        expect(under.belowFloor).toBe(true);
      }
    }
  }, 60_000);
});
