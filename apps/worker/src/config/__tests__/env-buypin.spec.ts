import { inspect } from 'node:util';
import { buildBuypinClient } from '../../adapters/buypin/buypin.module';
import { BuypinApiKey, buypinSource, forgetBuypinKey } from '../buypin-env';
import { EnvValidationError, loadEnv } from '../env';
import { SecretFileError } from '../secret-file';
import { TEST_ENV_SOURCE } from './test-env';
import { tonLiveSource } from './ton-live-env';

// D-108: BUYPIN_* settings. No file is touched: an injected reader stands in for the Docker secret.
const KEY = ['buypin', 'marker', 'not', 'a', 'real', 'key'].join('-');
const FILE = { BUYPIN_API_KEY_FILE: '/run/secrets/buypin_api_key' };
const LIVE = {
  ...FILE,
  BUYPIN_MODE: 'live',
  BUYPIN_COST_SURCHARGE_BPS: '250',
  BUYPIN_MIN_BALANCE_MICRO_USDT: '20000000',
};
const opened: string[] = [];
const read = (path: string): string => {
  opened.push(path);
  return KEY;
};
const PRODUCTION = { production: true, dryRun: false, read };
const DEV = { production: false, dryRun: false, read };

beforeEach(() => opened.splice(0));

const problems = (
  source: Record<string, string>,
  options: Parameters<typeof buypinSource>[1] = PRODUCTION,
): string => buypinSource(source, options).problems.join('\n');

describe('buypinSource', () => {
  it('off is the default: no config, no problem, no file opened, whatever else is set', () => {
    for (const source of [{}, FILE, { ...LIVE, BUYPIN_MODE: 'off' }]) {
      expect(buypinSource(source, PRODUCTION)).toEqual({ buypin: undefined, problems: [] });
    }
    expect(opened).toEqual([]);
  });

  it('a dry run opens no file and makes no config; live is refused there and outside production', () => {
    const readonly = { ...FILE, BUYPIN_MODE: 'readonly' };
    expect(buypinSource(readonly, { ...PRODUCTION, dryRun: true })).toEqual({
      buypin: undefined,
      problems: [],
    });
    for (const options of [{ ...PRODUCTION, dryRun: true }, DEV]) {
      expect(buypinSource(LIVE, options).buypin).toBeUndefined();
      expect(problems(LIVE, options)).toContain('BUYPIN_MODE: live is for production');
    }
    expect(opened).toEqual([]);
  });

  it('live needs the surcharge and the minimum balance; readonly does not', () => {
    const bare = { ...FILE, BUYPIN_MODE: 'live' };
    expect(problems(bare)).toContain('BUYPIN_COST_SURCHARGE_BPS: is required');
    expect(problems(bare)).toContain('BUYPIN_MIN_BALANCE_MICRO_USDT: is required');
    expect(buypinSource(LIVE, PRODUCTION).buypin).toMatchObject({
      mode: 'live',
      costSurchargeBps: 250,
      minBalanceMicroUsdt: 20_000_000n,
    });
    expect(buypinSource({ ...bare, BUYPIN_MODE: 'readonly' }, DEV).buypin).toMatchObject({
      mode: 'readonly',
      costSurchargeBps: null,
      minBalanceMicroUsdt: null,
    });
  });

  it.each([
    ['BUYPIN_MODE', 'LIVE'],
    ['BUYPIN_COST_SURCHARGE_BPS', '2.5'],
    ['BUYPIN_COST_SURCHARGE_BPS', '5001'],
    ['BUYPIN_COST_SURCHARGE_BPS', '-1'],
    ['BUYPIN_MIN_BALANCE_MICRO_USDT', '0'],
    ['BUYPIN_MIN_BALANCE_MICRO_USDT', '1e6'],
  ])('%s=%s is refused by name, never by value', (name, value) => {
    const text = problems({ ...LIVE, [name]: value });
    expect(text).toContain(`${name}: `);
    expect(buypinSource({ ...LIVE, [name]: value }, PRODUCTION).buypin).toBeUndefined();
  });

  it('the key: a file in production, one source only, not a placeholder, never quoted', () => {
    const inline = { BUYPIN_MODE: 'readonly', BUYPIN_API_KEY: KEY };
    expect(buypinSource(inline, DEV).buypin?.key.headerValueForBuypin()).toBe(KEY);
    expect(problems(inline)).toContain('an inline key is refused in production');
    expect(problems({ ...inline, BUYPIN_MODE: 'off' })).toContain('an inline key is refused');
    expect(problems({ ...inline, ...FILE }, DEV)).toContain('set only one of them');
    expect(problems({ BUYPIN_MODE: 'readonly' })).toContain('BUYPIN_API_KEY_FILE: is required');
    for (const bad of ['change-me-0123456789abcdef', `${KEY}\r\nx: y`, `${KEY} ${KEY}`, 'short']) {
      const text = problems(LIVE, { ...PRODUCTION, read: () => bad });
      expect(text).toContain('BUYPIN_API_KEY_FILE: the key ');
      expect(text).not.toContain(bad);
    }
    const unreadable = () => {
      throw new SecretFileError('the file is empty');
    };
    expect(problems(LIVE, { ...PRODUCTION, read: unreadable })).toBe(
      'BUYPIN_API_KEY_FILE: the file is empty',
    );
  });

  it("another secret's text is refused: it would be sent to BuyPin", () => {
    expect(problems(LIVE, { ...PRODUCTION, others: { wallet: KEY } })).toContain('WALLET_ENC_KEY');
    expect(problems({ ...LIVE, TON_API_KEY: KEY })).toContain('TON_API_KEY: must be two different');
    for (const name of ['BANK_FEED_ENC_KEY', 'TON_MNEMONIC_ENC', 'TELEGRAM_BOT_TOKEN']) {
      expect(problems({ ...LIVE, [name]: KEY })).toContain(`${name}: must be two different`);
    }
    const same = { sameAs: () => true, sameText: () => true };
    const text = problems(LIVE, { ...PRODUCTION, others: { fragment: same, witness: same } });
    expect(text).toContain('FRAGMENT_SESSION_ENC_KEY');
    expect(text).toContain('TON_WITNESS_API_KEY_FILE');
    expect(text).not.toContain(KEY);
  });

  it('the key prints and serializes as a placeholder, and leaves the environment', () => {
    const key = new BuypinApiKey(KEY);
    for (const text of [String(key), JSON.stringify({ key }), inspect({ key }, { depth: 5 })]) {
      expect(text).toContain('[redacted]');
      expect(text).not.toContain(KEY);
    }
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', BUYPIN_API_KEY: KEY, ...FILE };
    forgetBuypinKey(env);
    expect(env).toEqual({ NODE_ENV: 'test' });
  });
});

describe('loadEnv with BUYPIN_*', () => {
  const live = { ...TEST_ENV_SOURCE, ...tonLiveSource(), FULFILLMENT_DRY_RUN: 'false' };
  const load = (patch: Record<string, string>) => loadEnv({ ...live, ...patch }, read);

  it('an environment without any BUYPIN_* loads as before, and builds no client', () => {
    const fetch = jest.fn();
    for (const env of [loadEnv(TEST_ENV_SOURCE, read), load({})]) {
      expect(env.BUYPIN).toBeUndefined();
      expect(buildBuypinClient(env, fetch)).toBeNull();
    }
    expect(opened).toEqual([]);
  });

  it('readonly: a config with the redacting key; the client exists only without the dry run', () => {
    const env = load({ ...FILE, BUYPIN_MODE: 'readonly' });
    expect(env.BUYPIN?.mode).toBe('readonly');
    expect(inspect(env, { depth: 6 })).not.toContain(KEY);
    expect(buildBuypinClient(env, jest.fn())).not.toBeNull();
    // Second wall: a config beside a dry run builds nothing either.
    expect(buildBuypinClient({ ...env, FULFILLMENT_DRY_RUN: true }, jest.fn())).toBeNull();
  });

  it('live outside production stops the boot; the bankfeed role refuses every BUYPIN_* name', () => {
    expect(() => load(LIVE)).toThrow(/BUYPIN_MODE: live is for production/);
    const bankfeed = { ...TEST_ENV_SOURCE, WORKER_ROLE: 'bankfeed' };
    for (const name of ['BUYPIN_MODE', 'BUYPIN_API_KEY_FILE', 'BUYPIN_COST_SURCHARGE_BPS']) {
      expect(() => loadEnv({ ...bankfeed, [name]: 'x' }, read)).toThrow(EnvValidationError);
      expect(() => loadEnv({ ...bankfeed, [name]: 'x' }, read)).toThrow(
        `${name}: belongs to the fulfillment container`,
      );
    }
    expect(opened).toEqual([]);
  });
});
