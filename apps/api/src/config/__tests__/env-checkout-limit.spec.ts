import { EnvValidationError, loadEnv } from '../env';
import { TEST_ENV_SOURCE, TEST_WEBHOOK_SECRET } from './test-env';

function messageOf(source: Record<string, string>): string {
  try {
    loadEnv(source);
  } catch (error) {
    if (error instanceof EnvValidationError) return error.message;
    throw error;
  }
  throw new Error('expected loadEnv to throw');
}

// K7: the API copy of the worker's TON_MAX_PER_ORDER_NANO (nanotons, not a secret).
describe('CHECKOUT_MAX_TON_NANO', () => {
  const prod = {
    ...TEST_ENV_SOURCE,
    NODE_ENV: 'production',
    TRUST_PROXY: '127.0.0.1',
    WEB_URL: 'https://ggpin.uz',
    ADMIN_URL: 'https://admin.ggpin.uz',
    MINI_APP_URL: 'https://ggpin.uz/tg',
    TELEGRAM_BOT_MODE: 'webhook',
    TELEGRAM_WEBHOOK_URL: 'https://api.ggpin.uz/api/v1/telegram/webhook',
    TELEGRAM_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    OWNER_ALERT_CHAT_ID: '555000',
    BETA_MODE: 'open',
  };

  it('defaults outside production to the worker dry-run default (50 TON), also when blank', () => {
    expect(loadEnv({ ...TEST_ENV_SOURCE }).CHECKOUT_MAX_TON_NANO).toBe(50_000_000_000n);
    expect(loadEnv({ ...TEST_ENV_SOURCE, CHECKOUT_MAX_TON_NANO: '' }).CHECKOUT_MAX_TON_NANO).toBe(
      50_000_000_000n,
    );
  });

  it('keeps values above 2^53 exact (bigint)', () => {
    const big = '9007199254740993';
    expect(loadEnv({ ...TEST_ENV_SOURCE, CHECKOUT_MAX_TON_NANO: big }).CHECKOUT_MAX_TON_NANO).toBe(
      9_007_199_254_740_993n,
    );
  });

  it.each(['0', '00', '-1', '1.5', '1e9', ' 5', 'abc', '01'])(
    'refuses %j: a positive integer written with digits only',
    (bad) => {
      expect(messageOf({ ...TEST_ENV_SOURCE, CHECKOUT_MAX_TON_NANO: bad })).toContain(
        'CHECKOUT_MAX_TON_NANO: must be a positive integer',
      );
    },
  );

  it('is required in production, and the message blames nothing else', () => {
    const message = messageOf(prod);
    expect(message).toContain('CHECKOUT_MAX_TON_NANO: is required in production');
    expect(message).toContain('1 problem');
  });

  it('production accepts an explicit value', () => {
    expect(loadEnv({ ...prod, CHECKOUT_MAX_TON_NANO: '1000000000' }).CHECKOUT_MAX_TON_NANO).toBe(
      1_000_000_000n,
    );
  });
});
