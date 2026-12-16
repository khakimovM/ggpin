import { parseMajor } from '@repo/shared';
import { z } from 'zod';
import { BuypinError } from './buypin-http';
import { isBuypinProductId } from './buypin-sku';

// What we read from BuyPin's answers, and nothing more: the user's name and email in `/me` are never
// even parsed. A shape we do not know is BuypinError('SHAPE'), never a guess. Our money unit is
// micro-USDT; BuyPin's USD is read 1:1 as USDT (the same assumption as USDT_UZS, docs/06).

const DECIMALS = 6;
const PLAIN_USD = /^(0|[1-9]\d{0,8})(?:\.(\d{1,20}))?$/;

/**
 * A USD amount as micro-USDT. BuyPin writes prices as strings and the balance as a JSON number; a
 * number is printed in its shortest form first, so no float ever takes part in the arithmetic.
 * Exponents, signs, separators and blanks are refused. Digits past the 6th decimal (float noise of
 * a balance, `12.340000000000002`) are refused, or cut off with `rest: 'drop'`. Null = not an amount.
 */
export function usdToMicro(value: unknown, rest: 'refuse' | 'drop' = 'refuse'): bigint | null {
  const text = typeof value === 'number' ? String(value) : value;
  const match = typeof text === 'string' ? PLAIN_USD.exec(text) : null;
  if (match === null) return null;
  const [, whole = '', fraction = ''] = match;
  const extra = fraction.slice(DECIMALS);
  if (rest === 'refuse' && /[1-9]/.test(extra)) return null;
  const kept = fraction.slice(0, DECIMALS);
  return parseMajor('USDT', kept === '' ? whole : `${whole}.${kept}`);
}

export interface BuypinPlan {
  readonly active: boolean;
  /** Null: no end date (a lifetime plan). */
  readonly expiresAt: Date | null;
}

export interface BuypinAccount {
  readonly balanceMicroUsdt: bigint;
  readonly reseller: BuypinPlan;
  readonly validation: BuypinPlan;
}

const PlanSchema = z.object({ expires_at: z.iso.datetime({ offset: true }).nullish() }).nullish();

/** The docs name no currency in `/me`; if one is ever there, anything but USD is not ours to read. */
const UsdOnly = z.literal('USD').nullish();

const AccountSchema = z.object({
  success: z.literal(true),
  currency: UsdOnly,
  data: z.object({
    currency: UsdOnly,
    shop: z.object({
      has_active_tariff: z.boolean(),
      tariff: PlanSchema,
      has_active_validation_tariff: z.boolean().optional(),
      validation_tariff: PlanSchema,
    }),
    wallet: z.object({ balance: z.union([z.number(), z.string()]), currency: UsdOnly }),
  }),
});

function plan(flag: boolean | undefined, row: z.infer<typeof PlanSchema>): BuypinPlan {
  const end = row?.expires_at;
  return {
    // "Active" without a plan behind it is a contradiction: not active.
    active: flag === true && row !== null && row !== undefined,
    expiresAt: end === null || end === undefined ? null : new Date(end),
  };
}

/** A debt reads as an empty balance; digits below a micro-USDT are dropped (never rounded up). */
function balanceMicro(balance: number | string): bigint | null {
  // Such a number prints with an exponent (1e-7), which usdToMicro refuses.
  if (typeof balance === 'number' && balance < 1e-6) return 0n;
  return /^-\d/.test(String(balance)) ? 0n : usdToMicro(balance, 'drop');
}

/** GET /me. */
export function parseAccount(json: unknown): BuypinAccount {
  const parsed = AccountSchema.safeParse(json);
  if (!parsed.success) throw new BuypinError('SHAPE');
  const { shop, wallet } = parsed.data.data;
  const balance = balanceMicro(wallet.balance);
  if (balance === null) throw new BuypinError('SHAPE');
  return {
    balanceMicroUsdt: balance,
    reseller: plan(shop.has_active_tariff, shop.tariff),
    validation: plan(shop.has_active_validation_tariff, shop.validation_tariff),
  };
}

/** The longest recorded list has 19 packs; a list over this is not one we know. */
export const MAX_PRODUCTS = 1_000;

const ProductListSchema = z.object({
  success: z.literal(true),
  // BuyPin's manual-games list names its currency up here, beside the rows.
  currency: UsdOnly,
  data: z.array(z.unknown()).max(MAX_PRODUCTS),
});

const ProductSchema = z.object({
  id: z.string().refine(isBuypinProductId),
  price: z.union([z.string(), z.number()]),
  currency: UsdOnly,
  is_active: z.literal(true),
  stock: z.number().positive().nullish(),
  // Only automatic delivery is sold, and BuyPin marks it by leaving the field out: any value, a
  // future one included, is a delivery we have not looked at.
  fulfillment: z.null().optional(),
});

/**
 * GET /games/{key}/products: the price (micro-USDT) of every pack that can be bought right now and is
 * delivered automatically, by product id. A pack that is inactive, manual, out of stock, free,
 * malformed or listed twice has no price; only a broken list as a whole is an error.
 */
export function parsePrices(json: unknown): ReadonlyMap<string, bigint> {
  const list = ProductListSchema.safeParse(json);
  if (!list.success) throw new BuypinError('SHAPE');
  const prices = new Map<string, bigint>();
  const seen = new Set<string>();
  for (const row of list.data.data) {
    const id = z.object({ id: z.string() }).safeParse(row).data?.id;
    if (id === undefined) continue;
    const repeated = seen.has(id);
    seen.add(id);
    if (repeated) prices.delete(id);
    const product = ProductSchema.safeParse(row);
    if (repeated || !product.success) continue;
    const price = usdToMicro(product.data.price);
    if (price !== null && price > 0n) prices.set(id, price);
  }
  return prices;
}

const PlayerSchema = z.object({
  success: z.literal(true),
  data: z.object({ username: z.string() }),
});

/** The raw name of a 200 answer of validate-player, or null for any other shape. */
export function parsePlayerName(json: unknown): string | null {
  return PlayerSchema.safeParse(json).data?.data.username ?? null;
}

/** BuyPin's documented error body (`success: false`): a 422 of another shape is not BuyPin's word. */
export function isRefusalBody(json: unknown): boolean {
  return z.object({ success: z.literal(false) }).safeParse(json).success;
}
