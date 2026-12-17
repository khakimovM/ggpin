import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { openVoucherCode, sealVoucherCode } from '@repo/db';
import { EnvValidationError, loadEnv, loadProcessEnv } from '../env';
import { FragmentSessionKey } from '../fragment-session-env';
import { voucherKeysSource } from '../voucher-keys-env';
import { TEST_ENV_SOURCE } from './test-env';

// D-115: the gift-card keys of the fulfillment worker. Without them the worker boots exactly as
// before (cards off); with them a bought code can be sealed. Keys are random per run.

const newKey = (): string => randomBytes(32).toString('base64');
const dir = mkdtempSync(join(tmpdir(), 'ggpin-voucher-env-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

let files = 0;
function file(text: string): string {
  files += 1;
  const path = join(dir, `key-${String(files)}`);
  writeFileSync(path, text);
  chmodSync(path, 0o600);
  return path;
}

const ENC = newKey();
const HASH = newKey();
const encFile = file(`1:${ENC}\n`);
const hashFile = file(`${HASH}\n`);
const both = { VOUCHER_ENC_KEY_FILE: encFile, VOUCHER_HASH_KEY_FILE: hashFile };
const none = { wallet: undefined, fragment: undefined };

function problemsOf(extra: Record<string, string>): string {
  try {
    loadEnv({ ...TEST_ENV_SOURCE, ...extra });
    return '';
  } catch (error) {
    if (error instanceof EnvValidationError) return error.message;
    throw error;
  }
}

describe('worker env: gift-card keys (D-115)', () => {
  it('boots without them, and using them then says that cards are not configured', () => {
    for (const extra of [{}, { VOUCHER_ENC_KEY_FILE: devNull, VOUCHER_HASH_KEY_FILE: devNull }]) {
      const env = loadEnv({ ...TEST_ENV_SOURCE, ...extra });
      expect(env.VOUCHER_KEYS).toBeUndefined();
      expect(() => sealVoucherCode(env.VOUCHER_KEYS, { orderId: 'o', code: 'FAKE-CODE' })).toThrow(
        /not configured/,
      );
    }
  });

  it('with both files a code can be sealed; the config never prints a key', () => {
    const env = loadEnv({ ...TEST_ENV_SOURCE, ...both });
    const sealed = sealVoucherCode(env.VOUCHER_KEYS, { orderId: 'o-1', code: 'FAKE-CODE-000001' });
    expect(openVoucherCode(env.VOUCHER_KEYS?.enc, { orderId: 'o-1', ...sealed })).toBe(
      'FAKE-CODE-000001',
    );
    const keys = env.VOUCHER_KEYS;
    const printed = `${inspect(env, { depth: 9, showHidden: true })} ${JSON.stringify({ keys })}`;
    expect(printed).not.toContain(ENC);
    expect(printed).not.toContain(HASH);
  });

  it('refuses one file without the other, naming both variables', () => {
    expect(problemsOf({ VOUCHER_ENC_KEY_FILE: encFile })).toContain('set both or neither');
    expect(problemsOf({ ...both, VOUCHER_ENC_KEY_FILE: devNull })).toContain('set both or neither');
  });

  it('refuses a file that is missing or malformed, without its path or content', () => {
    const missing = join(dir, 'missing');
    expect(problemsOf({ ...both, VOUCHER_ENC_KEY_FILE: missing })).toContain(
      'VOUCHER_ENC_KEY_FILE: cannot be read',
    );
    const message = problemsOf({ ...both, VOUCHER_HASH_KEY_FILE: file(`1:${HASH}`) });
    expect(message).toContain('VOUCHER_HASH_KEY_FILE: ');
    expect(message).not.toContain(HASH);
    expect(message).not.toContain(dir);
  });

  it('refuses one key used twice: for both, or the wallet or Fragment key', () => {
    expect(problemsOf({ ...both, VOUCHER_HASH_KEY_FILE: file(ENC) })).toContain(
      'VOUCHER_HASH_KEY_FILE: must be a different key from VOUCHER_ENC_KEY',
    );
    const wallet = voucherKeysSource(both, false, { ...none, wallet: `${ENC}\n` });
    expect(wallet).toEqual({
      keys: undefined,
      problems: ['VOUCHER_ENC_KEY_FILE: must be a different key from WALLET_ENC_KEY'],
    });
    const fragment = voucherKeysSource(both, false, {
      ...none,
      fragment: new FragmentSessionKey(HASH),
    });
    expect(fragment.problems).toEqual([
      'VOUCHER_HASH_KEY_FILE: must be a different key from FRAGMENT_SESSION_ENC_KEY',
    ]);
  });

  it('a bankfeed worker refuses the names', () => {
    const bankfeed = { WORKER_ROLE: 'bankfeed', FULFILLMENT_DRY_RUN: 'true' };
    const message = problemsOf({ ...bankfeed, ...both });
    expect(message).toContain('VOUCHER_ENC_KEY_FILE: belongs to the fulfillment container');
    expect(message).toContain('VOUCHER_HASH_KEY_FILE: belongs to the fulfillment container');
  });

  it.each(['VOUCHER_ENC_KEY', 'VOUCHER_HASH_KEY'])(
    '%s, the key itself, is refused in every role',
    (name) => {
      const roles: Record<string, string>[] = [
        {},
        { WORKER_ROLE: 'fulfillment' },
        { WORKER_ROLE: 'bankfeed', FULFILLMENT_DRY_RUN: 'true' },
      ];
      for (const role of roles) {
        const message = problemsOf({ ...role, [name]: ENC });
        expect(message).toContain(`${name}: a gift-card key must not be set in the environment`);
        expect(message).not.toContain(ENC);
      }
    },
  );

  it('the paths leave the process environment after the boot read', () => {
    const source: NodeJS.ProcessEnv = { ...TEST_ENV_SOURCE, NODE_ENV: 'development', ...both };
    expect(loadProcessEnv(source).VOUCHER_KEYS).toBeDefined();
    expect(Object.keys(source).filter((name) => name.startsWith('VOUCHER_'))).toEqual([]);
  });
});
