import type { WorkerRole } from '@repo/shared';
import { EnvValidationError } from '../env';
import { supplierLimitWarnings } from '../supplier-env';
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

describe('supplierLimitWarnings (boot warnings, never a refusal)', () => {
  const env = (perOrder: string, daily: string, role: WorkerRole = 'fulfillment') => {
    const parsed = buildTestEnv({
      SUPPLIER_MAX_PER_ORDER_MICRO_USDT: perOrder,
      SUPPLIER_MAX_DAILY_MICRO_USDT: daily,
    });
    return { ...parsed, WORKER_ROLE: role };
  };

  it('warns when one order may cost more than a whole day allows', () => {
    const [warning, ...rest] = supplierLimitWarnings(env('200000000', '100000000'));
    expect(rest).toEqual([]);
    expect(warning).toMatch(/SUPPLIER_MAX_PER_ORDER_MICRO_USDT is above SUPPLIER_MAX_DAILY/);
    // Names only: no amount of ours is printed.
    expect(warning).not.toMatch(/\d{3}/);
  });

  it.each([
    ['50000000', '100000000', 'fulfillment'],
    ['100000000', '100000000', 'fulfillment'],
    ['200000000', '100000000', 'bankfeed'],
  ] as const)('per order %s, daily %s, role %s: nothing to say', (perOrder, daily, role) => {
    expect(supplierLimitWarnings(env(perOrder, daily, role))).toEqual([]);
  });

  it('the defaults (200 per order, 500 a day) say nothing', () => {
    expect(supplierLimitWarnings(buildTestEnv({}))).toEqual([]);
  });
});
