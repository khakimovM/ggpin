import { betaModeOf, isBetaAllowed } from '../beta-env';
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

// A production env that boots once BETA_MODE is set (env-hardening.spec.ts "production extras").
const PROD: Record<string, string> = {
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
  CHECKOUT_MAX_TON_NANO: '50000000000',
};

describe('loadEnv: closed beta gate (D-73 (12))', () => {
  it('dev and test default to open with an empty allowlist', () => {
    for (const NODE_ENV of ['test', 'development']) {
      const env = loadEnv({ ...TEST_ENV_SOURCE, NODE_ENV });
      expect(env.BETA_MODE).toBeUndefined();
      expect(betaModeOf(env)).toBe('open');
      expect(env.BETA_ALLOWLIST_TELEGRAM_IDS).toEqual([]);
    }
  });

  it('production has no default: a missing BETA_MODE stops the boot, naming the variable', () => {
    expect(messageOf(PROD)).toContain('BETA_MODE: is required in production');
    expect(messageOf({ ...PROD, BETA_MODE: '  ' })).toContain('BETA_MODE: is required');
    expect(betaModeOf(loadEnv({ ...PROD, BETA_MODE: 'open' }))).toBe('open');
  });

  it('closed parses the allowlist to Telegram ids (spaces and empty items ignored)', () => {
    const env = loadEnv({
      ...PROD,
      BETA_MODE: 'closed',
      BETA_ALLOWLIST_TELEGRAM_IDS: ' 111111111 , 222222222,',
    });
    expect(env.BETA_MODE).toBe('closed');
    expect(env.BETA_ALLOWLIST_TELEGRAM_IDS).toEqual([111111111n, 222222222n]);
  });

  it.each(['', '  ', ',', ' , , '])(
    'closed with an empty allowlist (%j) refuses to boot, in every NODE_ENV',
    (list) => {
      for (const source of [PROD, TEST_ENV_SOURCE]) {
        const message = messageOf({
          ...source,
          BETA_MODE: 'closed',
          BETA_ALLOWLIST_TELEGRAM_IDS: list,
        });
        expect(message).toContain('BETA_ALLOWLIST_TELEGRAM_IDS: must list at least one');
      }
    },
  );

  it.each(['Closed', 'on', 'true', 'beta'])('refuses BETA_MODE=%j', (value) => {
    expect(messageOf({ ...TEST_ENV_SOURCE, BETA_MODE: value })).toContain('BETA_MODE');
  });

  it.each(['abc', '12,x', '-5', '1.5', '@owner'])('refuses a non-numeric allowlist %j', (list) => {
    const message = messageOf({
      ...TEST_ENV_SOURCE,
      BETA_MODE: 'closed',
      BETA_ALLOWLIST_TELEGRAM_IDS: list,
    });
    expect(message).toMatch(/BETA_ALLOWLIST_TELEGRAM_IDS(\.\d+)?: must be a comma-separated list/);
    expect(message).not.toContain(list);
  });
});

describe('isBetaAllowed', () => {
  const list = [111n, 222n] as const;

  it('open lets everyone through', () => {
    expect(isBetaAllowed({ BETA_MODE: 'open', BETA_ALLOWLIST_TELEGRAM_IDS: [] }, 9n)).toBe(true);
    expect(isBetaAllowed({ BETA_ALLOWLIST_TELEGRAM_IDS: [] }, 9n)).toBe(true);
  });

  it('closed lets only the listed ids through', () => {
    const config = { BETA_MODE: 'closed', BETA_ALLOWLIST_TELEGRAM_IDS: list } as const;
    expect(isBetaAllowed(config, 111n)).toBe(true);
    expect(isBetaAllowed(config, 222n)).toBe(true);
    expect(isBetaAllowed(config, 333n)).toBe(false);
  });
});
