import type { Env } from '../../config/env';

/**
 * The parsed live pricing settings (K1/K2) an e2e config needs when it switches the dry run off by
 * spreading an object (not through loadEnv): the same test values as LIVE_PRICING_ENV.
 */
export const LIVE_PRICING_CONFIG = {
  FX_USDT_UZS_MIN: '10000',
  FX_USDT_UZS_MAX: '16000',
  FX_TON_USDT_MIN: '0.5',
  FX_TON_USDT_MAX: '20',
  FX_USDT_UZS_SPREAD_BPS: 100,
  FX_SOURCE_MAX_DIVERGENCE_BPS: 200,
  FX_DOWNSIDE_MAX_BPS: 300,
  FRAGMENT_STAR_PRICE_MICRO_USD: 15_000n,
  FRAGMENT_PREMIUM_3M_PRICE_MICRO_USD: 11_990_000n,
  FRAGMENT_PREMIUM_6M_PRICE_MICRO_USD: 15_990_000n,
  FRAGMENT_PREMIUM_12M_PRICE_MICRO_USD: 28_990_000n,
} as const satisfies Partial<Env>;
