import { loadVoucherEncKeys, type VoucherEncKeys } from '@repo/db';

/**
 * VOUCHER_ENC_KEY_FILE (D-115): the Docker-secret file with the keys that open a gift-card code for
 * the owner of its order (format and rules: @repo/db vouchers/). Not set, or /dev/null (compose's
 * default): cards are off, the api boots as before, and openVoucherCode(undefined, ...) says so when
 * it is called. A file that cannot be used is a boot problem. The api never sees the hash key
 * (WORKER_ONLY_SECRETS) and has no inline variant of this one.
 */
export interface VoucherKeyConfig {
  readonly VOUCHER_ENC_KEYS?: VoucherEncKeys | undefined;
}

export function voucherKeySource(source: Readonly<Record<string, string | undefined>>): {
  readonly config: VoucherKeyConfig;
  readonly problems: readonly string[];
} {
  const production = source['NODE_ENV'] === 'production';
  const { key, problem } = loadVoucherEncKeys(source['VOUCHER_ENC_KEY_FILE'], { production });
  return {
    config: { VOUCHER_ENC_KEYS: key },
    problems: problem === null ? [] : [`VOUCHER_ENC_KEY_FILE: ${problem}`],
  };
}
