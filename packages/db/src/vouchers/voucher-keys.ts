import { createSecretKey, type KeyObject } from 'node:crypto';
import { inspect } from 'node:util';

// The two keys of the gift-card codes. Server side only: @repo/db is never part of a web bundle.
//
// * VOUCHER_ENC_KEY seals a code (AES-256-GCM). The worker and the api hold it: the worker seals
//   what it bought, the api opens it for the owner of the order. The file holds one key per line,
//   `<version>:<base64 of 32 bytes>`. Voucher.codeEnc never changes, so an old key is never removed:
//   a rotation ADDS a line, the highest version seals, every version opens.
// * VOUCHER_HASH_KEY makes Voucher.codeHash (HMAC-SHA256), the duplicate check. The worker only,
//   and it is never rotated: a new key would not recognise the codes hashed before.
//
// Neither is the wallet or the Fragment key. No message here carries a key or a part of one.

const KEY_BYTES = 32;
export const MAX_VOUCHER_KEY_VERSION = 9999;
const BASE64_KEY = /^[A-Za-z0-9+/]{43}=$/;
const ENC_LINE = /^([1-9]\d{0,3}):([A-Za-z0-9+/]{43}=)$/;

/** Why a key text is refused: safe for a boot error (the caller names the variable). */
export class VoucherKeyFormatError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'VoucherKeyFormatError';
  }
}

/** The name of another secret that is this very key (base64 text), or undefined. */
export type ForeignKeyCheck = (base64Key: string) => string | undefined;

function keyOf(base64Key: string, foreign: ForeignKeyCheck | undefined): KeyObject {
  const bytes = Buffer.from(base64Key, 'base64');
  try {
    const canonical = BASE64_KEY.test(base64Key) && bytes.toString('base64') === base64Key;
    // One repeated byte is a broken generator ("AAAA..."), not a random key.
    if (!canonical || bytes.length !== KEY_BYTES || bytes.every((byte) => byte === bytes[0])) {
      throw new VoucherKeyFormatError('a key must be 32 random bytes written in base64');
    }
    const other = foreign?.(base64Key);
    if (other !== undefined) {
      throw new VoucherKeyFormatError(`must be a different key from ${other}`);
    }
    return createSecretKey(bytes);
  } finally {
    bytes.fill(0);
  }
}

const holds = (key: KeyObject, base64Key: string): boolean =>
  BASE64_KEY.test(base64Key) && key.equals(createSecretKey(Buffer.from(base64Key, 'base64')));

/** The encryption keys by version. Prints and serializes as a placeholder. */
export class VoucherEncKeys {
  readonly #keys: ReadonlyMap<number, KeyObject>;
  /** The version that seals new codes: the highest one. */
  readonly currentVersion: number;

  private constructor(keys: ReadonlyMap<number, KeyObject>) {
    this.#keys = keys;
    this.currentVersion = Math.max(...keys.keys());
  }

  static parse(text: string, foreign?: ForeignKeyCheck): VoucherEncKeys {
    const keys = new Map<number, KeyObject>();
    for (const line of text.trim().split(/\r?\n/)) {
      const match = ENC_LINE.exec(line.trim());
      if (match === null) {
        throw new VoucherKeyFormatError(
          'every line must be <version>:<base64 of 32 random bytes>, version 1 to 9999',
        );
      }
      const [, version = '', base64Key = ''] = match;
      if (keys.has(Number(version))) {
        throw new VoucherKeyFormatError(`version ${version} is there twice`);
      }
      const key = keyOf(base64Key, foreign);
      if ([...keys.values()].some((known) => known.equals(key))) {
        throw new VoucherKeyFormatError(`version ${version} repeats the key of another version`);
      }
      keys.set(Number(version), key);
    }
    return new VoucherEncKeys(keys);
  }

  /** For voucher-crypto.ts only. A KeyObject never prints its bytes. */
  keyOfVersion(version: number): KeyObject | undefined {
    return this.#keys.get(version);
  }

  /** Is this base64 key one of these? */
  includes(base64Key: string): boolean {
    return [...this.#keys.values()].some((key) => holds(key, base64Key));
  }

  toJSON(): string {
    return '[redacted]';
  }

  toString(): string {
    return '[redacted]';
  }

  [inspect.custom](): string {
    return 'VoucherEncKeys([redacted])';
  }
}

/** The key of Voucher.codeHash. Prints and serializes as a placeholder. */
export class VoucherHashKey {
  readonly #key: KeyObject;

  private constructor(key: KeyObject) {
    this.#key = key;
  }

  static parse(text: string, foreign?: ForeignKeyCheck): VoucherHashKey {
    return new VoucherHashKey(keyOf(text.trim(), foreign));
  }

  /** For voucher-crypto.ts only. */
  keyForHash(): KeyObject {
    return this.#key;
  }

  toJSON(): string {
    return '[redacted]';
  }

  toString(): string {
    return '[redacted]';
  }

  [inspect.custom](): string {
    return 'VoucherHashKey([redacted])';
  }
}
