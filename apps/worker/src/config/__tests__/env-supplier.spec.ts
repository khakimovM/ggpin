import { EnvValidationError } from '../env';
import { buildTestEnv } from './test-env';

// D-108 (7): the supplier limits have defaults (today's production env boots unchanged) and refuse
// values that would switch the protection off.

describe('the supplier limits', () => {
  it('without the variables, or with a blank one: 500 USDT in 24 h, 50 of it refunded alone, 45 minutes', () => {
    const env = buildTestEnv({ SUPPLIER_MAX_DAILY_MICRO_USDT: '' });
    expect(env.SUPPLIER_MAX_DAILY_MICRO_USDT).toBe(500_000_000n);
    expect(env.SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT).toBe(50_000_000n);
    expect(env.SUPPLIER_CONFIRM_TIMEOUT_MS).toBe(2_700_000);
  });

  it('reads exact integers', () => {
    const env = buildTestEnv({
      SUPPLIER_MAX_DAILY_MICRO_USDT: '50000000',
      SUPPLIER_CONFIRM_TIMEOUT_MS: '3600000',
    });
    expect(env.SUPPLIER_MAX_DAILY_MICRO_USDT).toBe(50_000_000n);
    expect(env.SUPPLIER_CONFIRM_TIMEOUT_MS).toBe(3_600_000);
  });

  it.each([
    ['SUPPLIER_MAX_DAILY_MICRO_USDT', '0'],
    ['SUPPLIER_MAX_DAILY_MICRO_USDT', '-1'],
    ['SUPPLIER_MAX_DAILY_MICRO_USDT', '500.5'],
    ['SUPPLIER_MAX_DAILY_MICRO_USDT', '1e9'],
    ['SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT', '0'],
    ['SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT', '12.5'],
    ['SUPPLIER_CONFIRM_TIMEOUT_MS', '299999'],
    ['SUPPLIER_CONFIRM_TIMEOUT_MS', '21600001'],
  ])('%s=%j is refused at boot', (name, value) => {
    expect(() => buildTestEnv({ [name]: value })).toThrow(EnvValidationError);
  });
});
