import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { VoucherHashKey, openVoucherCode, sealVoucherCode } from '@repo/db';
import { EnvValidationError } from '../env';
import { buildTestEnv } from './test-env';

// D-115: the api opens a gift-card code for the owner of the order. It holds the encryption key
// only, and boots without it exactly as before. Keys are random per run.

const newKey = (): string => randomBytes(32).toString('base64');
const dir = mkdtempSync(join(tmpdir(), 'ggpin-voucher-env-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function file(name: string, text: string): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  chmodSync(path, 0o600);
  return path;
}

describe('api env: VOUCHER_ENC_KEY_FILE (D-115)', () => {
  const voucher = { orderId: 'o-1', codeEnc: 'AAAA', keyVersion: 1 };

  it.each([
    ['not set', {}],
    ['/dev/null', { VOUCHER_ENC_KEY_FILE: devNull }],
    ['empty', { VOUCHER_ENC_KEY_FILE: '' }],
  ])('%s: the api boots, and opening a code says that cards are not configured', (_name, extra) => {
    const env = buildTestEnv(extra);
    expect(env.VOUCHER_ENC_KEYS).toBeUndefined();
    expect(() => openVoucherCode(env.VOUCHER_ENC_KEYS, voucher)).toThrow(/not configured/);
  });

  it('opens what the worker sealed with the same key, and never prints it', () => {
    const key = newKey();
    const env = buildTestEnv({ VOUCHER_ENC_KEY_FILE: file('good', `1:${key}\n`) });
    const enc = env.VOUCHER_ENC_KEYS;
    if (enc === undefined) throw new Error('the key was not loaded');
    const code = 'FAKE-CODE-000001';
    const sealed = sealVoucherCode(
      { enc, hash: VoucherHashKey.parse(newKey()) },
      { orderId: 'o-1', code },
    );
    expect(openVoucherCode(env.VOUCHER_ENC_KEYS, { orderId: 'o-1', ...sealed })).toBe(code);
    expect(inspect(env, { depth: 9, showHidden: true })).not.toContain(key);
    expect(JSON.stringify({ enc })).not.toContain(key);
  });

  it('refuses to boot with a file it cannot use, naming the variable only', () => {
    const key = newKey();
    for (const path of [join(dir, 'missing'), file('empty', ''), file('no-version', key)]) {
      let caught: unknown;
      try {
        buildTestEnv({ VOUCHER_ENC_KEY_FILE: path });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(EnvValidationError);
      expect(String(caught)).toContain('VOUCHER_ENC_KEY_FILE: ');
      expect(String(caught)).not.toContain(dir);
      expect(String(caught)).not.toContain(key);
    }
  });

  it.each(['VOUCHER_ENC_KEY', 'VOUCHER_HASH_KEY'])('refuses %s, the key itself', (name) => {
    const key = newKey();
    let message = '';
    try {
      buildTestEnv({ [name]: key });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain(`${name}: a gift-card key must not be set in the environment`);
    expect(message).not.toContain(key);
  });

  it('refuses to boot with the hash key: that one is the worker’s', () => {
    expect(() => buildTestEnv({ VOUCHER_HASH_KEY_FILE: '/run/secrets/voucher_hash_key' })).toThrow(
      /VOUCHER_HASH_KEY_FILE: worker-only secret/,
    );
  });
});
