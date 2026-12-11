import { TASHKENT_UTC_OFFSET_MINUTES } from '@repo/shared';
import { z } from 'zod';
import type { TonWitnessConfig } from '../../config/ton-witness-env';
import { PriceSourceError, decimalRate, getJson, type PriceFetch } from './json-get';

// The three public rate sources of K1, each read from its OWN documentation (fixtures in
// __tests__/__fixtures__/fx/ cite the same pages). NOT YET SEEN LIVE: the first live run confirms
// these shapes (docs/06 "Jonli narx manbalari"); any other shape fails closed (no rate written).
//
// - tonapi `GET /v2/rates?tokens=gram&currencies=usd` (opentonapi OpenAPI 3.0.0 "REST api to TON
//   blockchain explorer" 2.0.0, https://tonapi.io/v2/openapi.yml, read 2026-12-08): 200 =
//   `{ rates: { <token>: TokenRates } }`, TokenRates.prices = `{ <CURRENCY>: number }` (example
//   `{"GRAM": 1.3710752873163712}`). Its docs say the rates are for display: that is why the value
//   is only used when Binance agrees (FX_SOURCE_MAX_DIVERGENCE_BPS).
// - Binance spot `GET /api/v3/ticker/price?symbol=GRAMUSDT` on https://data-api.binance.vision
//   ("For APIs that only send public market data", binance-spot-api-docs rest-api.md, read
//   2026-12-08): `{ "symbol": "LTCBTC", "price": "4.00000200" }`. No key.
// - Central Bank of Uzbekistan `GET https://cbu.uz/ru/arkhiv-kursov-valyut/json/USD/<yyyy-mm-dd>/`
//   (cbu.uz "Веб-мастерам", read 2026-12-08): a JSON list of { id, Code, Ccy, CcyNm_*, Nominal,
//   Rate, Diff, Date }. No key. Field types and the Date format are not shown on that page: a
//   string or a number is accepted for Rate/Nominal, `dd.mm.yyyy` or `yyyy-mm-dd` for Date.

export const TONAPI_RATES_ORIGIN = 'https://tonapi.io';
export const BINANCE_DATA_ORIGIN = 'https://data-api.binance.vision';
export const CBU_ORIGIN = 'https://cbu.uz';
export const TONAPI_TOKEN = 'gram';
// Binance renamed the coin's spot pair: TONUSDT is halted (status BREAK, a frozen last price), the
// live market is GRAMUSDT (checked 2026-12-11; tonapi already names the token `gram`).
export const BINANCE_TON_SYMBOL = 'GRAMUSDT';
/** A CBU rate dated more than this before today (Tashkent) is too old (long holidays included). */
export const CBU_MAX_AGE_DAYS = 7;

const TonapiRatesSchema = z.object({
  rates: z.record(z.string(), z.object({ prices: z.record(z.string(), z.unknown()).optional() })),
});

const BinanceTickerSchema = z.object({ symbol: z.string(), price: z.string() });

const CbuRowSchema = z.object({
  Ccy: z.string(),
  Nominal: z.union([z.string(), z.number()]),
  Rate: z.union([z.string(), z.number()]),
  Date: z.string(),
});
const CbuListSchema = z.array(z.unknown());

/** The one value under a key equal to one of `names` (case-insensitive); two matches = none. */
function only<T>(record: Readonly<Record<string, T>>, names: readonly string[]): T | undefined {
  const hits = Object.entries(record).filter(([key]) => names.includes(key.toLowerCase()));
  return hits.length === 1 ? hits[0]?.[1] : undefined;
}

export interface TonapiOptions {
  readonly fetch: PriceFetch;
  /** The D-60 (2) tonapi key; sent only when the witness is the mainnet host. */
  readonly witness: TonWitnessConfig | undefined;
}

/** TON in USD from tonapi. */
export async function tonapiTonUsd({ fetch, witness }: TonapiOptions): Promise<string> {
  const source = 'tonapi';
  const headers: Record<string, string> =
    witness !== undefined && witness.endpoint === TONAPI_RATES_ORIGIN
      ? { authorization: witness.key.authorizationHeader() }
      : {};
  const url = `${TONAPI_RATES_ORIGIN}/v2/rates?tokens=${TONAPI_TOKEN}&currencies=usd`;
  const parsed = TonapiRatesSchema.safeParse(await getJson(url, { fetch, source, headers }));
  if (!parsed.success) throw new PriceSourceError(source, 'SHAPE');
  const token = only(parsed.data.rates, [TONAPI_TOKEN, 'ton']);
  const price = token?.prices === undefined ? undefined : only(token.prices, ['usd']);
  const rate = decimalRate(price);
  if (rate === null) throw new PriceSourceError(source, 'SHAPE');
  return rate;
}

/** TON in USDT from Binance's spot ticker. */
export async function binanceTonUsdt(fetch: PriceFetch): Promise<string> {
  const source = 'binance';
  const url = `${BINANCE_DATA_ORIGIN}/api/v3/ticker/price?symbol=${BINANCE_TON_SYMBOL}`;
  const parsed = BinanceTickerSchema.safeParse(await getJson(url, { fetch, source }));
  if (!parsed.success || parsed.data.symbol !== BINANCE_TON_SYMBOL) {
    throw new PriceSourceError(source, 'SHAPE');
  }
  const rate = decimalRate(parsed.data.price);
  if (rate === null) throw new PriceSourceError(source, 'SHAPE');
  return rate;
}

const DAY_MS = 86_400_000;

/** The Tashkent calendar day of `now` as `yyyy-mm-dd`. */
export function tashkentDay(now: Date): string {
  return new Date(now.getTime() + TASHKENT_UTC_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

/** The UTC-midnight epoch ms of a CBU `Date` (`dd.mm.yyyy` or `yyyy-mm-dd`), or null. */
function cbuDay(text: string): number | null {
  const dotted = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const [y, m, d] = dotted
    ? [dotted[3], dotted[2], dotted[1]]
    : iso
      ? [iso[1], iso[2], iso[3]]
      : [undefined, undefined, undefined];
  if (y === undefined || m === undefined || d === undefined) return null;
  const at = Date.UTC(Number(y), Number(m) - 1, Number(d));
  const date = new Date(at);
  return date.getUTCDate() === Number(d) && date.getUTCMonth() === Number(m) - 1 ? at : null;
}

/** The official USD rate (so'm per 1 USD) the Central Bank set for today, Tashkent time. */
export async function cbuUsdUzs(fetch: PriceFetch, now: Date): Promise<string> {
  const source = 'cbu';
  const today = tashkentDay(now);
  const url = `${CBU_ORIGIN}/ru/arkhiv-kursov-valyut/json/USD/${today}/`;
  const list = CbuListSchema.safeParse(await getJson(url, { fetch, source }));
  if (!list.success) throw new PriceSourceError(source, 'SHAPE');
  const rows = list.data.flatMap((item) => {
    const row = CbuRowSchema.safeParse(item);
    return row.success && row.data.Ccy === 'USD' ? [row.data] : [];
  });
  const [row, extra] = rows;
  if (row === undefined || extra !== undefined) throw new PriceSourceError(source, 'SHAPE');
  if (String(row.Nominal) !== '1') throw new PriceSourceError(source, 'SHAPE');
  const rate = decimalRate(row.Rate);
  const day = cbuDay(row.Date);
  if (rate === null || day === null) throw new PriceSourceError(source, 'SHAPE');
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  // CBU publishes the next working day's rate ahead: one day ahead is fine, more is not.
  if (day > todayMs + DAY_MS || day < todayMs - CBU_MAX_AGE_DAYS * DAY_MS) {
    throw new PriceSourceError(source, 'STALE');
  }
  return rate;
}
