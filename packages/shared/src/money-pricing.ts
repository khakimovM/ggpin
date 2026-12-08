// Quote pricing math (phase 3 plan "Pricing math", steps 1-11). Part of the money module
// (.claude/rules/40-domain-money.md): no other file computes a price. Every cost-side step
// rounds UP and every ceiling for what we may be charged rounds DOWN, so rounding can never
// leave us paying more than the customer was quoted for.
import {
  applyMarkup,
  convertPair,
  convertPairForCost,
  type FxPair,
  mulDiv,
  MoneyError,
  roundUpToSom,
} from './money';
import { fixedPriceFloorTiyin } from './money-fixed-floor';
import { totalAfterDiscount } from './money-purchase';

// Split out to keep this file within the size limit; still the money module (rules/40).
export * from './money-fixed-floor';
export * from './money-purchase';
export * from './money-ton-limits';

/** Currencies a supplier cost can be denominated in (Fragment pays TON, suppliers USDT). */
export const COST_CURRENCIES = ['TON', 'USDT'] as const;
export type CostCurrency = (typeof COST_CURRENCIES)[number];

/** The stored FX pair that converts a cost currency into so'm. */
export const COST_FX_PAIR = { TON: 'TON_UZS', USDT: 'USDT_UZS' } as const satisfies Record<
  CostCurrency,
  FxPair
>;

function positiveInt(value: number, name: string): bigint {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new MoneyError(`${name} must be a positive integer`);
  }
  return BigInt(value);
}

function requireBigInt(value: bigint, name: string, min: bigint): void {
  if (typeof value !== 'bigint') throw new MoneyError(`${name} must be a bigint`);
  if (value < min) throw new MoneyError(`${name} must be at least ${min}`);
}

export interface CostForQuantityInput {
  /** CostSnapshot.costMinor, in TON nano or USDT micro. */
  readonly snapshotCostMinor: bigint;
  /** CostSnapshot.basisQuantity: how many units the snapshot cost buys. */
  readonly basisQuantity: number;
  /** Units being priced. */
  readonly quantity: number;
  /** `sku`: the snapshot prices one pack and the quantity must be exactly that pack.
   *  `product`: the snapshot is per `basisQuantity` units and scales proportionally. */
  readonly scope: 'sku' | 'product';
}

/** Step 1: cost of `quantity` units in the snapshot's currency minor units. Rounds UP. */
export function costForQuantity(input: CostForQuantityInput): bigint {
  const { snapshotCostMinor, basisQuantity, quantity, scope } = input;
  requireBigInt(snapshotCostMinor, 'snapshot cost', 1n);
  const basis = positiveInt(basisQuantity, 'basis quantity');
  const wanted = positiveInt(quantity, 'quantity');
  if (scope === 'sku') {
    if (basis !== wanted) throw new MoneyError('SKU snapshot only prices its own pack size');
    return snapshotCostMinor;
  }
  return mulDiv(snapshotCostMinor, wanted, basis, 'up');
}

export interface PriceFromCostInput {
  readonly costMinor: bigint;
  readonly costCurrency: CostCurrency;
  /** FxRate.rate of `COST_FX_PAIR[costCurrency]`. */
  readonly rate: string;
  readonly markupBps: number;
  readonly minMarginTiyin: bigint;
}

export interface PriceFromCost {
  /** Our cost in tiyin (step 2). */
  readonly costTiyin: bigint;
  /** Customer price in tiyin, a whole number of so'm (steps 3-4). */
  readonly priceTiyin: bigint;
}

/**
 * Steps 2-4: cost to tiyin (UP), the larger of "cost + markup" and "cost + minimum margin"
 * (UP), then up to a whole so'm. Never below cost + minMarginTiyin.
 */
export function priceFromCost(input: PriceFromCostInput): PriceFromCost {
  const { costMinor, costCurrency, rate, markupBps, minMarginTiyin } = input;
  requireBigInt(costMinor, 'cost', 1n);
  requireBigInt(minMarginTiyin, 'minimum margin', 0n);
  const costTiyin = convertPairForCost({
    amount: costMinor,
    pair: COST_FX_PAIR[costCurrency],
    from: costCurrency,
    rate,
  });
  const marked = applyMarkup(costTiyin, markupBps, 'up');
  const floor = costTiyin + minMarginTiyin;
  return { costTiyin, priceTiyin: roundUpToSom(marked > floor ? marked : floor) };
}

/** Where a package price comes from: the owner's fixed price (D-87) or the cost formula. */
export const SKU_PRICE_SOURCES = ['FIXED', 'FORMULA'] as const;
export type SkuPriceSource = (typeof SKU_PRICE_SOURCES)[number];

export interface ResolveSkuPriceInput extends PriceFromCostInput {
  /** `Sku.fixedPriceTiyin` of the pricing package: whole so'm for `packQuantity` units, or null. */
  readonly fixedPriceTiyin: bigint | null;
  /** Quantity of the pricing package (the one whose markup, margin and fixed price apply). */
  readonly packQuantity: number;
  /** Units being priced: the package's own quantity, or a typed quantity (Stars). */
  readonly quantity: number;
}

export interface ResolvedSkuPrice extends PriceFromCost {
  /** What the formula alone would charge (steps 2-4), shown next to a fixed price. */
  readonly formulaPriceTiyin: bigint;
  readonly source: SkuPriceSource;
  /**
   * The least a FIXED price may be (`fixedPriceFloorTiyin`): after the worst-case rewards it still
   * covers cost (tiyin, rounded UP) + the TON network fee + the minimum margin (D-87, SA M-1).
   */
  readonly floorTiyin: bigint;
  /**
   * A FIXED price below the floor: never sold (quote 503, catalog `null`), recomputed on every
   * read (D-87 (3)). Always false for a FORMULA price (its markup carries rewards and fees).
   */
  readonly belowFloor: boolean;
}

/**
 * The price of a package or a typed quantity (D-87). No fixed price: the formula (`priceFromCost`).
 * A fixed price sells its own package as is; a typed quantity priced from that package scales it
 * by `quantity / packQuantity`, rounded UP to a whole so'm. Only a FIXED price is held to the
 * floor; below it `belowFloor` says it must not be sold. When `belowFloor` is false,
 * `maxCostFor` (no discount) never throws and never goes below the cost.
 */
export function resolveSkuPrice(input: ResolveSkuPriceInput): ResolvedSkuPrice {
  const { costTiyin, priceTiyin: formulaPriceTiyin } = priceFromCost(input);
  const floorTiyin = fixedPriceFloorTiyin({ ...input, costTiyin });
  const fixed = input.fixedPriceTiyin;
  const priceTiyin =
    fixed === null
      ? formulaPriceTiyin
      : scaledFixedPrice(fixed, input.packQuantity, input.quantity);
  return {
    costTiyin,
    formulaPriceTiyin,
    priceTiyin,
    source: fixed === null ? 'FORMULA' : 'FIXED',
    floorTiyin,
    belowFloor: fixed !== null && priceTiyin < floorTiyin,
  };
}

function scaledFixedPrice(fixedTiyin: bigint, packQuantity: number, quantity: number): bigint {
  requireBigInt(fixedTiyin, 'fixed price', 1n);
  if (fixedTiyin % 100n !== 0n) throw new MoneyError('fixed price must be a whole so‘m');
  const pack = positiveInt(packQuantity, 'pack quantity');
  const wanted = positiveInt(quantity, 'quantity');
  if (wanted === pack) return fixedTiyin;
  return roundUpToSom(mulDiv(fixedTiyin, wanted, pack, 'up'));
}

export interface MaxCostInput {
  readonly costMinor: bigint;
  readonly costCurrency: CostCurrency;
  readonly rate: string;
  readonly priceTiyin: bigint;
  readonly discountTiyin: bigint;
  readonly minMarginTiyin: bigint;
  /** PRICE_TOLERANCE_BPS: how far the real cost may drift above the quoted cost. */
  readonly toleranceBps: number;
  /**
   * What the price must still leave on top of cost + minimum margin (SA L-4): for a FIXED price
   * the worst-case rewards and the TON fee (`fixedPriceReserveTiyin`); absent (0) for a FORMULA
   * price, whose markup carries them (D-72 (10)).
   */
  readonly reserveTiyin?: bigint;
}

/**
 * Steps 6-8: the most fulfillment may pay for this order, in cost-currency minor units.
 * The lower of the drift tolerance and the margin floor (what the customer actually pays,
 * minus the minimum margin, converted back and rounded DOWN). Both caps round down so the
 * ceiling is never generous. Throws if the result would be below the quoted cost: that means
 * the price cannot cover its own cost plus margin and must not become a quote.
 *
 * Called ONLY when a quote is issued. The result is stored (`Quote.maxCostMinor`, copied to
 * `Order.maxCostMinor`) and is the single ceiling fulfillment uses; the worker never recomputes
 * it and never reads PRICE_TOLERANCE_BPS (see `StoredCostCeiling` in fulfillment/cost-ceiling.ts).
 */
export function maxCostFor(input: MaxCostInput): bigint {
  const { costMinor, costCurrency, rate, priceTiyin, discountTiyin, minMarginTiyin } = input;
  requireBigInt(costMinor, 'cost', 1n);
  requireBigInt(priceTiyin, 'price', 0n);
  requireBigInt(discountTiyin, 'discount', 0n);
  requireBigInt(minMarginTiyin, 'minimum margin', 0n);
  const reserveTiyin = input.reserveTiyin ?? 0n;
  requireBigInt(reserveTiyin, 'reserve', 0n);
  const byTolerance = applyMarkup(costMinor, input.toleranceBps, 'down');
  const byMargin = convertPair({
    amount: priceTiyin - discountTiyin - minMarginTiyin - reserveTiyin,
    pair: COST_FX_PAIR[costCurrency],
    from: 'UZS',
    rate,
    rounding: 'down',
  });
  const maxCostMinor = byTolerance < byMargin ? byTolerance : byMargin;
  if (maxCostMinor < costMinor) {
    throw new MoneyError('maxCost is below the quoted cost: price does not cover cost plus margin');
  }
  return maxCostMinor;
}

/**
 * Step 10, display only: price of one unit given the price of a pack. Rounds UP so the
 * "from X per unit" hint is never lower than what a pack really costs per unit.
 */
export function unitDisplayPrice(fromPriceTiyin: bigint, quantity: number): bigint {
  requireBigInt(fromPriceTiyin, 'price', 0n);
  return mulDiv(fromPriceTiyin, 1n, positiveInt(quantity, 'quantity'), 'up');
}

/** The step "{price}/oy" is rounded UP to: whole 100 so'm (owner decision Q6, phase 6). */
export const PER_MONTH_DISPLAY_STEP_TIYIN = 10_000n;

/**
 * Display only: the price of one unit of a pack (Premium: so'm per month, "55 000 so‘m/oy"),
 * rounded UP to a whole `stepTiyin` (owner decision Q6, phase 6: 100 so'm), so the hint is never
 * below what the pack really costs per unit. Never charged: the price paid comes from a quote.
 */
export function perUnitDisplayTiyin(priceTiyin: bigint, units: number, stepTiyin: bigint): bigint {
  requireBigInt(stepTiyin, 'step', 1n);
  return mulDiv(unitDisplayPrice(priceTiyin, units), 1n, stepTiyin, 'up') * stepTiyin;
}

/**
 * Admin price preview (`GET /admin/products/:id/price-preview`): the price `resolveSkuPrice` gives
 * for these inputs, and the margin it leaves (price − cost in so'm). `belowMinMargin` is true when
 * that margin is under `minMarginTiyin`: never for a formula price, but a fixed price may be.
 * `belowFloor` is the stricter FIXED test (rewards and fee too); the preview shows those numbers
 * with `available: false` (D-87).
 */
export interface PricePreview extends PriceFromCost {
  readonly marginTiyin: bigint;
  readonly belowMinMargin: boolean;
}

export interface SkuPricePreview extends ResolvedSkuPrice, PricePreview {}

export function skuPricePreview(input: ResolveSkuPriceInput): SkuPricePreview {
  const resolved = resolveSkuPrice(input);
  const marginTiyin = resolved.priceTiyin - resolved.costTiyin;
  return { ...resolved, marginTiyin, belowMinMargin: marginTiyin < input.minMarginTiyin };
}

/** The formula-only preview (no fixed price), kept for callers that price one formula pack. */
export function pricePreview(input: PriceFromCostInput): PricePreview {
  const { costTiyin, priceTiyin, marginTiyin, belowMinMargin } = skuPricePreview({
    ...input,
    fixedPriceTiyin: null,
    packQuantity: 1,
    quantity: 1,
  });
  return { costTiyin, priceTiyin, marginTiyin, belowMinMargin };
}

export interface OrderProfitInput {
  readonly priceTiyin: bigint;
  readonly discountTiyin: bigint;
  /** `Order.costCurrency` as stored. */
  readonly costCurrency: string;
  /** `Order.costMinor`: the locked cost in TON nano / USDT micro. */
  readonly costMinor: bigint;
  /** The order's own FX snapshot (`Order.fxRateId`): its pair and rate. */
  readonly fxPair: string;
  readonly rate: string;
}

/**
 * Gross profit of one order in tiyin (docs/03 «Nima qayerda hisoblanadi»): what the customer
 * paid (price − discount) minus the locked cost in so'm at the order's own FX snapshot. The cost
 * rounds UP, so the profit is never over-stated; it may be negative. Throws MoneyError when the
 * stored currency or the snapshot's pair cannot price this cost (never a guessed rate).
 */
export function orderGrossProfitTiyin(input: OrderProfitInput): bigint {
  const currency = COST_CURRENCIES.find((code) => code === input.costCurrency);
  if (currency === undefined) throw new MoneyError('unknown cost currency');
  const pair = COST_FX_PAIR[currency];
  if (input.fxPair !== pair) throw new MoneyError(`the FX snapshot is not ${pair}`);
  requireBigInt(input.costMinor, 'cost', 0n);
  const paid = totalAfterDiscount(input.priceTiyin, input.discountTiyin);
  return (
    paid - convertPairForCost({ amount: input.costMinor, pair, from: currency, rate: input.rate })
  );
}
