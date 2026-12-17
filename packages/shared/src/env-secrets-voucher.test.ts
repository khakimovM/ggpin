import { describe, expect, it } from 'vitest';
import {
  ALL_SECRET_ENV_NAMES,
  VOUCHER_INLINE_KEYS,
  apiSecretProblems,
  workerSecretProblems,
} from './env-secrets';

const VALUE = 'S3cr3t-value-that-must-not-be-printed';

describe('gift-card key files (D-115)', () => {
  it('the api may hold the encryption key file but refuses the hash key file', () => {
    expect(workerSecretProblems({ VOUCHER_ENC_KEY_FILE: VALUE })).toEqual([]);
    const problems = workerSecretProblems({ VOUCHER_HASH_KEY_FILE: VALUE });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('VOUCHER_HASH_KEY_FILE');
    expect(problems[0]).not.toContain(VALUE);
  });

  it('the worker refuses neither, and both names are known secrets', () => {
    const source = { VOUCHER_ENC_KEY_FILE: VALUE, VOUCHER_HASH_KEY_FILE: VALUE };
    expect(apiSecretProblems(source)).toEqual([]);
    expect(ALL_SECRET_ENV_NAMES).toEqual(expect.arrayContaining(Object.keys(source)));
  });

  it.each(VOUCHER_INLINE_KEYS)(
    '%s itself is refused by the api and by every worker role',
    (name) => {
      for (const problems of [workerSecretProblems, apiSecretProblems]) {
        const found = problems({ [name]: VALUE });
        expect(found).toEqual([
          expect.stringContaining(`${name}: a gift-card key must not be set`),
        ]);
        expect(found[0]).toContain(`${name}_FILE`);
        expect(found[0]).not.toContain(VALUE);
        expect(problems({ [name]: ' ' })).toEqual([]);
      }
      expect(ALL_SECRET_ENV_NAMES).toContain(name);
    },
  );

  it('any other spelling of the key is refused too; the file names and other names are not', () => {
    for (const name of [
      'VOUCHER_ENC_KEY_V2',
      'VOUCHER_ENC_KEYS',
      'VOUCHER_HASH_KEY_BASE64',
      'VOUCHER_ENC_KEY_FILE_OLD',
      'voucher_enc_key',
      'Voucher_Hash_Key',
    ]) {
      const key = name.toUpperCase().includes('ENC') ? 'VOUCHER_ENC_KEY' : 'VOUCHER_HASH_KEY';
      for (const problems of [workerSecretProblems, apiSecretProblems]) {
        const found = problems({ [name]: VALUE });
        expect(found, name).toHaveLength(1);
        expect(found[0]).toContain(`${name}: a gift-card key must not be set`);
        expect(found[0]).toContain(`use ${key}_FILE`);
        expect(found[0]).not.toContain(VALUE);
      }
    }
    const fine = { voucher_enc_key_file: VALUE, VOUCHER_ENC_KEY_FILE: VALUE, VOUCHER_MODE: 'off' };
    expect(workerSecretProblems(fine)).toEqual([]);
    expect(apiSecretProblems({ ...fine, VOUCHER_HASH_KEY_FILE: VALUE })).toEqual([]);
  });
});
