import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import {
  VoucherEncKeys,
  VoucherHashKey,
  VoucherKeyFormatError,
  type ForeignKeyCheck,
} from './voucher-keys.js';

// Reads a voucher key file once, at boot. The api and the worker share it, so "cards are off" means
// the same in both:
// * no variable, or the secret is /dev/null (compose's default for a secret that is not set yet):
//   not configured. The process boots as it did before cards existed.
// * a file that is there but missing, open to others, empty or malformed: a boot problem. Cards that
//   look ready and then fail on the first paid order would be worse.

export interface VoucherKeyFileOptions {
  readonly production: boolean;
  readonly platform?: string;
  readonly foreign?: ForeignKeyCheck | undefined;
}

export interface VoucherKeyLoad<T> {
  /** Undefined: not configured, or refused (then `problem` says why). */
  readonly key: T | undefined;
  /** Never the path or the value. */
  readonly problem: string | null;
}

class RefusedFile extends Error {}

/** The text of the file, or undefined for a character device (/dev/null). */
function readPrivateFile(path: string, platform: string): string | undefined {
  const fd = openSync(path, 'r');
  try {
    // Checked on the opened descriptor: the file cannot be swapped before the read.
    const stat = fstatSync(fd);
    if (stat.isCharacterDevice()) return undefined;
    if (!stat.isFile()) throw new RefusedFile('is not a regular file');
    if (platform !== 'win32' && (stat.mode & 0o177) !== 0) {
      throw new RefusedFile('file permissions are wider than 0600 (chmod 0400 or 0600)');
    }
    const text = readFileSync(fd, 'utf8').trim();
    if (text === '') throw new RefusedFile('the file is empty');
    return text;
  } finally {
    closeSync(fd);
  }
}

function load<T>(
  path: string | undefined,
  { production, platform = process.platform, foreign }: VoucherKeyFileOptions,
  parse: (text: string, foreign?: ForeignKeyCheck) => T,
): VoucherKeyLoad<T> {
  if (path === undefined) return { key: undefined, problem: null };
  if (production && platform === 'win32') {
    return { key: undefined, problem: 'Windows cannot check the file mode in production' };
  }
  try {
    const text = readPrivateFile(path, platform);
    return { key: text === undefined ? undefined : parse(text, foreign), problem: null };
  } catch (error) {
    const known = error instanceof RefusedFile || error instanceof VoucherKeyFormatError;
    return { key: undefined, problem: known ? error.message : 'cannot be read' };
  }
}

/** VOUCHER_ENC_KEY_FILE (worker and api). */
export function loadVoucherEncKeys(
  path: string | undefined,
  options: VoucherKeyFileOptions,
): VoucherKeyLoad<VoucherEncKeys> {
  return load(path, options, (text, foreign) => VoucherEncKeys.parse(text, foreign));
}

/** VOUCHER_HASH_KEY_FILE (worker only). */
export function loadVoucherHashKey(
  path: string | undefined,
  options: VoucherKeyFileOptions,
): VoucherKeyLoad<VoucherHashKey> {
  return load(path, options, (text, foreign) => VoucherHashKey.parse(text, foreign));
}
