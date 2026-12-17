import { createHash, createHmac, randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  VoucherCryptoError,
  VoucherEncKeys,
  VoucherHashKey,
  VoucherKeyFormatError,
  openVoucherCode,
  sealVoucherCode,
  type VoucherCryptoProblem,
} from './index';

const key = (): string => randomBytes(32).toString('base64');
const K1 = key();
const K2 = key();
const HASH = key();
const CODE = 'FAKE0-CARD1-CODE2';
const keys = { enc: VoucherEncKeys.parse(`1:${K1}`), hash: VoucherHashKey.parse(HASH) };
const seal = (orderId = 'order-a', code = CODE) => sealVoucherCode(keys, { orderId, code });

function problemOf(run: () => unknown): VoucherCryptoProblem | 'OPENED' {
  try {
    run();
    return 'OPENED';
  } catch (error) {
    if (!(error instanceof VoucherCryptoError)) throw error;
    expect(`${error.message} ${inspect(error)}`).not.toContain(CODE);
    return error.problem;
  }
}

/** The blob with one bit of byte `index` flipped. */
function flipped(blob: string, index: number): string {
  const bytes = Buffer.from(blob, 'base64');
  bytes.writeUInt8(bytes.readUInt8(index) ^ 1, index);
  return bytes.toString('base64');
}

describe('sealVoucherCode / openVoucherCode', () => {
  it('opens for its own order and shows the last four characters', () => {
    const sealed = seal();
    expect(openVoucherCode(keys.enc, { orderId: 'order-a', ...sealed })).toBe(CODE);
    expect(sealed).toMatchObject({ codeLast4: 'ODE2', keyVersion: 1 });
    expect(sealed.codeEnc).not.toContain(CODE);
    expect(Buffer.from(sealed.codeEnc, 'base64').toString('latin1')).not.toContain('CARD1');
  });

  it('does not open for another order', () => {
    const sealed = seal();
    expect(problemOf(() => openVoucherCode(keys.enc, { ...sealed, orderId: 'order-b' }))).toBe(
      'CANNOT_OPEN',
    );
  });

  it('does not open with a bit flipped in the nonce, the tag or the text, or cut short', () => {
    const { codeEnc, keyVersion } = seal();
    const length = Buffer.from(codeEnc, 'base64').length;
    const cut = (bytes: number) =>
      Buffer.from(codeEnc, 'base64').subarray(0, bytes).toString('base64');
    for (const damaged of [
      flipped(codeEnc, 0),
      flipped(codeEnc, 12),
      flipped(codeEnc, length - 1),
      cut(length - 1),
      cut(27),
      cut(5),
      `${codeEnc} `,
      'not base64!',
      '',
    ]) {
      const voucher = { orderId: 'order-a', codeEnc: damaged, keyVersion };
      expect(problemOf(() => openVoucherCode(keys.enc, voucher))).toBe('CANNOT_OPEN');
    }
  });

  it('does not open under another key version, known or not', () => {
    const both = VoucherEncKeys.parse(`1:${K1}\n2:${K2}`);
    const voucher = { orderId: 'order-a', ...seal() };
    expect(problemOf(() => openVoucherCode(both, { ...voucher, keyVersion: 2 }))).toBe(
      'CANNOT_OPEN',
    );
    for (const keyVersion of [3, null]) {
      expect(problemOf(() => openVoucherCode(both, { ...voucher, keyVersion }))).toBe(
        'UNKNOWN_KEY',
      );
    }
    // The same key under another number: the version is part of what is authenticated.
    const renamed = VoucherEncKeys.parse(`2:${K1}`);
    expect(problemOf(() => openVoucherCode(renamed, { ...voucher, keyVersion: 2 }))).toBe(
      'CANNOT_OPEN',
    );
  });

  it('keeps old codes readable after a rotation; new ones use the highest version', () => {
    const before = { orderId: 'order-a', ...seal() };
    const rotated = VoucherEncKeys.parse(`2:${K2}\n1:${K1}\n`);
    const after = sealVoucherCode(
      { enc: rotated, hash: keys.hash },
      { orderId: 'order-b', code: CODE },
    );
    expect(after.keyVersion).toBe(2);
    expect(openVoucherCode(rotated, before)).toBe(CODE);
    expect(openVoucherCode(rotated, { orderId: 'order-b', ...after })).toBe(CODE);
    expect(after.codeHash).toBe(before.codeHash);
  });

  it('uses a fresh 12-byte nonce each time, and one hash per code', () => {
    const sealed = Array.from({ length: 50 }, () => seal());
    const nonces = sealed.map((s) => s.codeEnc.slice(0, 16)); // 16 base64 characters = 12 bytes
    expect(new Set(nonces).size).toBe(50);
    expect(new Set(sealed.map((s) => s.codeHash)).size).toBe(1);
    expect(sealed[0]?.codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('finds the same code in another order, however it is written, and no other code', () => {
    const { codeHash } = seal();
    for (const spelling of [
      `  ${CODE}\n`,
      CODE.toLowerCase(),
      'FAKE0CARD1CODE2',
      'FAKE0 CARD1\u00a0CODE2',
      'FAKE0\u2013CARD1\u2212CODE2', // en dash, minus sign
      'FAKE0\u207bCARD1\ufe63CODE2', // superscript minus, small hyphen: dashes only after NFKC
      '\uff26AKE0-CARD\uff11-CODE2', // full-width F and 1
      '\u200bFAKE0-\u200fCARD1-CO\u00adDE2\ufeff', // zero width, right-to-left mark, soft hyphen, BOM
      'FAKE0-\u2066CARD1\u2069-CODE2\ufe0f\u3164\u2800', // isolates, variation selector, fillers
    ]) {
      expect(seal('order-b', spelling).codeHash, JSON.stringify(spelling)).toBe(codeHash);
    }
    // A letter and its accent kept apart by an invisible joiner are still one letter.
    expect(seal('order-a', 'CAFE\u200d\u0301-1').codeHash).toBe(
      seal('order-b', 'caf\u00e9 1').codeHash,
    );
    for (const other of ['FAKE0-CARD1-CODE3', 'FAKE0_CARD1_CODE2', 'FAKE0-CARD1-C\u041eDE2']) {
      expect(seal('order-b', other).codeHash).not.toBe(codeHash);
    }
    const otherKey = { enc: keys.enc, hash: VoucherHashKey.parse(key()) };
    expect(sealVoucherCode(otherKey, { orderId: 'order-a', code: CODE }).codeHash).not.toBe(
      codeHash,
    );
  });

  it('hashes the same text for ever: the rule is frozen from the first card sold', () => {
    const fixed = VoucherHashKey.parse(createHash('sha256').update('test only').digest('base64'));
    const hashOf = (code: string) =>
      sealVoucherCode({ enc: keys.enc, hash: fixed }, { orderId: 'o', code }).codeHash;
    const expected = createHmac('sha256', createHash('sha256').update('test only').digest());
    expect(hashOf('fake0\u2011card1 \u200dcode2')).toBe(
      expected.update('FAKE0CARD1CODE2').digest('hex'),
    );
  });

  it('keeps a code with an invisible character exactly as it came: it is paid for', () => {
    const odd = 'FAKE0-\u200bCARD1-\u202eCODE2';
    const sealed = seal('order-a', ` ${odd} `);
    expect(openVoucherCode(keys.enc, { orderId: 'order-a', ...sealed })).toBe(odd);
    expect(sealed.codeLast4).toBe('ODE2');
    const lower = seal('order-a', CODE.toLowerCase());
    expect(openVoucherCode(keys.enc, { orderId: 'order-a', ...lower })).toBe(CODE.toLowerCase());
  });

  it('shows no part of a short code', () => {
    expect(seal('order-a', 'ABCD-EFGH-12').codeLast4).toBeNull();
    expect(seal('order-a', 'ABCD-EFGH-1234').codeLast4).toBe('1234');
  });

  it('refuses a code that is empty, too long or holds control characters', () => {
    for (const code of ['', '   ', 'A'.repeat(513), 'AB\u0000CD', 'AB\nCD', 'AB\ud800CD']) {
      expect(problemOf(() => seal('order-a', code))).toBe('BAD_CODE');
    }
  });

  it('refuses a code of nothing but spaces, dashes and invisible characters', () => {
    for (const code of [
      '---',
      '\u2013 \u2014',
      '\u200b',
      '\u200f\u2060\u00ad',
      '\u3164 - \u2800',
    ]) {
      expect(
        problemOf(() => seal('order-a', code)),
        JSON.stringify(code),
      ).toBe('BAD_CODE');
    }
  });

  it('says that cards are not configured when the keys are missing', () => {
    expect(problemOf(() => sealVoucherCode(undefined, { orderId: 'order-a', code: CODE }))).toBe(
      'NOT_CONFIGURED',
    );
    const voucher = { orderId: 'order-a', ...seal() };
    expect(problemOf(() => openVoucherCode(undefined, voucher))).toBe('NOT_CONFIGURED');
    expect(new VoucherCryptoError('NOT_CONFIGURED').message).toContain('VOUCHER_ENC_KEY_FILE');
  });
});

describe('the key texts', () => {
  it.each([
    ['an empty text', ''],
    ['no version', K1],
    ['version 0', `0:${K1}`],
    ['a version over 9999', `10000:${K1}`],
    ['a short key', `1:${randomBytes(16).toString('base64')}`],
    ['one repeated byte', `1:${Buffer.alloc(32, 7).toString('base64')}`],
    ['a key that is not canonical base64', `1:${'A'.repeat(42)}B=`],
    ['hex', `1:${randomBytes(32).toString('hex')}`],
    ['a version twice', `1:${K1}\n1:${K2}`],
    ['one key under two versions', `1:${K1}\n2:${K1}`],
    ['a second broken line', `1:${K1}\nsomething`],
  ])('refuses %s without repeating it', (_name, text) => {
    let caught: unknown;
    try {
      VoucherEncKeys.parse(text);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(VoucherKeyFormatError);
    if (text !== '') expect(String(caught)).not.toContain(text);
    expect(String(caught)).not.toContain(K1);
  });

  it('refuses a key that is another secret of the process, naming that secret', () => {
    const foreign = (text: string) => (text === K1 ? 'WALLET_ENC_KEY' : undefined);
    expect(() => VoucherEncKeys.parse(`1:${K1}`, foreign)).toThrow(/WALLET_ENC_KEY/);
    expect(() => VoucherHashKey.parse(K1, foreign)).toThrow(/WALLET_ENC_KEY/);
    expect(() => VoucherHashKey.parse(`1:${K1}`)).toThrow(VoucherKeyFormatError);
  });

  it('never print a key', () => {
    for (const holder of [keys.enc, keys.hash]) {
      const printed = `${String(holder)} ${JSON.stringify({ holder })} ${inspect(holder, { depth: 9, showHidden: true })}`;
      expect(printed).toContain('[redacted]');
      for (const secret of [K1, HASH]) {
        expect(printed).not.toContain(secret);
        expect(printed).not.toContain(Buffer.from(secret, 'base64').toString('hex'));
      }
    }
  });
});
