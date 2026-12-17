import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import type { VoucherEncKeys, VoucherHashKey } from './voucher-keys.js';

// How a gift-card code is kept (docs/10): AES-256-GCM with a fresh 12-byte nonce, the order id and
// the key version bound as AAD. A blob copied to another order's row, or a row whose keyVersion was
// changed, does not open. Format: base64(nonce 12 | tag 16 | ciphertext), as the worker's other blobs.

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** As the contract: `OrderDetail.voucher.code` is 1..512 characters (docs/04). */
const MAX_CODE_LENGTH = 512;
/** A code with fewer letters and digits than this shows none of them: 4 of 8 is half the code. */
const MIN_LENGTH_FOR_LAST4 = 12;

export type VoucherCryptoProblem = 'NOT_CONFIGURED' | 'BAD_CODE' | 'UNKNOWN_KEY' | 'CANNOT_OPEN';

const MESSAGES: Readonly<Record<VoucherCryptoProblem, string>> = {
  NOT_CONFIGURED:
    'voucher keys are not configured: gift cards are off (set VOUCHER_ENC_KEY_FILE, and VOUCHER_HASH_KEY_FILE in the worker)',
  BAD_CODE:
    'a voucher code must be 1 to 512 characters without control characters, and hold more than spaces, dashes and invisible characters',
  UNKNOWN_KEY: 'the voucher was sealed with a key version this process does not have',
  CANNOT_OPEN: 'the voucher cannot be opened (another order, another key or a damaged blob)',
};

/** Never carries the code, the blob or a key: safe for logs. */
export class VoucherCryptoError extends Error {
  constructor(readonly problem: VoucherCryptoProblem) {
    super(MESSAGES[problem]);
    this.name = 'VoucherCryptoError';
  }
}

/** What the worker needs to store a code it bought. */
export interface VoucherSealKeys {
  readonly enc: VoucherEncKeys;
  readonly hash: VoucherHashKey;
}

/** The Voucher columns made from one code. */
export interface SealedVoucherCode {
  readonly codeEnc: string;
  readonly codeHash: string;
  readonly codeLast4: string | null;
  readonly keyVersion: number;
}

/** JSON keeps the parts apart whatever the order id holds. */
const aadOf = (orderId: string, keyVersion: number): Buffer =>
  Buffer.from(JSON.stringify(['ggpin.voucher', keyVersion, orderId]), 'utf8');

// What two spellings of one code may differ in: spaces, every kind of dash, and characters nobody sees
// (zero width, direction marks, soft hyphen, fillers, the blank braille cell).
const NOT_PART_OF_A_CODE =
  /[\s\p{Pd}\p{Cf}\p{Default_Ignorable_Code_Point}\u02D7\u2043\u2212\u2800]/gu;

/**
 * The text codeHash is made from: NFKC (full-width and other look-alike forms), upper case, without
 * the characters above. Two different codes that differ only in these are then one code: a needless
 * manual review of an order, never a code sold twice.
 *
 * FROZEN from the first card sold: the hash key is never rotated and old codes are not hashed again,
 * so any change here would let an old code through as a new one (docs/10, the test holds examples).
 */
function hashedTextOf(code: string): string {
  return code.normalize('NFKC').toUpperCase().replace(NOT_PART_OF_A_CODE, '').normalize('NFKC');
}

function last4Of(code: string): string | null {
  const shown = code.replace(/[^A-Za-z0-9]/g, '');
  return shown.length < MIN_LENGTH_FOR_LAST4 ? null : shown.slice(-4);
}

/**
 * Seals one code for one order. Surrounding spaces are dropped, nothing else is changed: the customer
 * gets what the supplier sent. A code with an invisible character inside is therefore accepted as it
 * is (it is paid for, and refusing it would lose it); only codeHash looks past such characters.
 * `keys` undefined (cards are off in this process) throws NOT_CONFIGURED: check for the keys BEFORE
 * buying a card.
 */
export function sealVoucherCode(
  keys: VoucherSealKeys | undefined,
  input: { readonly orderId: string; readonly code: string },
): SealedVoucherCode {
  if (keys === undefined) throw new VoucherCryptoError('NOT_CONFIGURED');
  const code = input.code.trim();
  const hashed = hashedTextOf(code);
  // \p{Cs}: half of a surrogate pair, which UTF-8 would silently turn into another character.
  if (hashed === '' || code.length > MAX_CODE_LENGTH || /[\p{Cc}\p{Cs}]/u.test(code)) {
    throw new VoucherCryptoError('BAD_CODE');
  }
  const keyVersion = keys.enc.currentVersion;
  const key = keys.enc.keyOfVersion(keyVersion);
  if (key === undefined) throw new VoucherCryptoError('UNKNOWN_KEY');
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadOf(input.orderId, keyVersion));
  const body = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  return {
    codeEnc: Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64'),
    codeHash: createHmac('sha256', keys.hash.keyForHash()).update(hashed, 'utf8').digest('hex'),
    codeLast4: last4Of(code),
    keyVersion,
  };
}

/** Opens a stored code for the order it belongs to; throws VoucherCryptoError otherwise. */
export function openVoucherCode(
  keys: VoucherEncKeys | undefined,
  voucher: {
    readonly orderId: string;
    readonly codeEnc: string;
    readonly keyVersion: number | null;
  },
): string {
  if (keys === undefined) throw new VoucherCryptoError('NOT_CONFIGURED');
  const { keyVersion } = voucher;
  const key = keyVersion === null ? undefined : keys.keyOfVersion(keyVersion);
  if (key === undefined || keyVersion === null) throw new VoucherCryptoError('UNKNOWN_KEY');
  const blob = Buffer.from(voucher.codeEnc, 'base64');
  if (!BASE64.test(voucher.codeEnc) || blob.toString('base64') !== voucher.codeEnc) {
    throw new VoucherCryptoError('CANNOT_OPEN');
  }
  try {
    // An explicit tag length: GCM must never accept a shortened tag.
    const decipher = createDecipheriv('aes-256-gcm', key, blob.subarray(0, NONCE_BYTES), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(aadOf(voucher.orderId, keyVersion));
    decipher.setAuthTag(blob.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
    const body = blob.subarray(NONCE_BYTES + TAG_BYTES);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    throw new VoucherCryptoError('CANNOT_OPEN');
  }
}
