import { EnvValidationError, loadEnv } from '../env';
import { rateWithin } from '../pricing-env';
import { TEST_ENV_SOURCE } from './test-env';
import { LIVE_PRICING_ENV, tonLiveSource } from './ton-live-env';

// K1/K2 (D-35 (a), (h)): a live fulfillment worker refuses to boot without the live price sources'
// bounds and prices, or with values outside the code's guard rails; a dry run ignores them.
const live = (overrides: Record<string, string | undefined> = {}) => ({
  ...TEST_ENV_SOURCE,
  ...tonLiveSource(),
  FULFILLMENT_DRY_RUN: 'false',
  ...overrides,
});

function problemsOf(source: Record<string, string | undefined>): string[] {
  try {
    loadEnv(source);
    return [];
  } catch (error) {
    if (error instanceof EnvValidationError) return [...error.problems];
    throw error;
  }
}

describe('live pricing settings (K1/K2)', () => {
  it('a live worker with every setting boots, and the values reach the config typed', () => {
    const env = loadEnv(live());
    expect(env.FX_TON_USDT_MIN).toBe('0.5');
    expect(env.FX_USDT_UZS_SPREAD_BPS).toBe(100);
    expect(env.FX_SOURCE_MAX_DIVERGENCE_BPS).toBe(200);
    expect(env.FRAGMENT_PREMIUM_12M_PRICE_MICRO_USD).toBe(28_990_000n);
  });

  it.each(Object.keys(LIVE_PRICING_ENV))('a live worker without %s refuses to boot', (name) => {
    expect(problemsOf(live({ [name]: undefined })).join('\n')).toContain(name);
  });

  it.each([
    ['FX_TON_USDT_MIN', '25', 'must be below FX_TON_USDT_MAX'],
    ['FX_USDT_UZS_MAX', '30000', 'must lie within 9000..20000'],
    ['FX_TON_USDT_MIN', '0.1', 'must lie within 0.5..50'],
    ['FRAGMENT_STAR_PRICE_MICRO_USD', '150000', 'must be within 5000..50000'],
    ['FRAGMENT_PREMIUM_3M_PRICE_MICRO_USD', '1200', 'must be within 3000000..40000000'],
    ['FX_USDT_UZS_SPREAD_BPS', '1001', 'FX_USDT_UZS_SPREAD_BPS'],
    ['FX_SOURCE_MAX_DIVERGENCE_BPS', '0', 'FX_SOURCE_MAX_DIVERGENCE_BPS'],
    ['FX_TON_USDT_MAX', '1e3', 'FX_TON_USDT_MAX'],
    ['FRAGMENT_STAR_PRICE_MICRO_USD', '0.015', 'FRAGMENT_STAR_PRICE_MICRO_USD'],
  ])('%s=%s is refused (%s)', (name, value, reason) => {
    expect(problemsOf(live({ [name]: value })).join('\n')).toContain(reason);
  });

  it('a dry run needs none of them (the simulators price), but a malformed one is still refused', () => {
    expect(problemsOf({ ...TEST_ENV_SOURCE, FULFILLMENT_DRY_RUN: 'true' })).toEqual([]);
    expect(
      problemsOf({ ...TEST_ENV_SOURCE, FULFILLMENT_DRY_RUN: 'true', FX_TON_USDT_MIN: 'abc' }),
    ).toEqual([expect.stringContaining('FX_TON_USDT_MIN')]);
  });

  it('rateWithin compares exactly, bounds included', () => {
    expect(rateWithin('TON_USDT', '0.5', '0.5', '20')).toBe(true);
    expect(rateWithin('TON_USDT', '20.000', '0.5', '20')).toBe(true);
    expect(rateWithin('TON_USDT', '20.0000001', '0.5', '20')).toBe(false);
    expect(rateWithin('USDT_UZS', '9999.99', '10000', '16000')).toBe(false);
  });
});
