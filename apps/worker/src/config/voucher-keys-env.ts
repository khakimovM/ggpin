import { loadVoucherEncKeys, loadVoucherHashKey, type VoucherSealKeys } from '@repo/db';

// The gift-card keys of the fulfillment worker (D-115; formats: @repo/db vouchers/voucher-keys.ts):
//
// - VOUCHER_ENC_KEY_FILE: the Docker-secret file of the keys that seal a bought code. The api holds
//   the same keys in a file of its own.
// - VOUCHER_HASH_KEY_FILE: the key of Voucher.codeHash, this worker only.
//
// Neither set (or both /dev/null, compose's default): cards are off and the worker boots as before;
// sealVoucherCode(undefined, ...) says so when it is called. One without the other, or a file that
// cannot be used, is a boot problem. There is no inline variant: a key never sits in an env file.

type Source = Readonly<Record<string, string | undefined>>;

const ENC = 'VOUCHER_ENC_KEY_FILE';
const HASH = 'VOUCHER_HASH_KEY_FILE';

/** The keys already read by this process: a gift-card key may be none of them. */
export interface PayoutKeys {
  readonly wallet: string | undefined;
  readonly fragment: { sameAs(base64Key: string): boolean } | undefined;
}

export interface VoucherKeysSource {
  readonly keys: VoucherSealKeys | undefined;
  readonly problems: readonly string[];
}

export function voucherKeysSource(
  source: Source,
  production: boolean,
  others: PayoutKeys,
): VoucherKeysSource {
  const payoutKey = (base64Key: string): string | undefined => {
    if (others.wallet?.trim() === base64Key) return 'WALLET_ENC_KEY';
    return others.fragment?.sameAs(base64Key) === true ? 'FRAGMENT_SESSION_ENC_KEY' : undefined;
  };
  const enc = loadVoucherEncKeys(source[ENC], { production, foreign: payoutKey });
  const hash = loadVoucherHashKey(source[HASH], {
    production,
    foreign: (base64Key) =>
      enc.key?.includes(base64Key) === true ? ENC.replace('_FILE', '') : payoutKey(base64Key),
  });
  const problems: string[] = [];
  if (enc.problem !== null) problems.push(`${ENC}: ${enc.problem}`);
  if (hash.problem !== null) problems.push(`${HASH}: ${hash.problem}`);
  if (problems.length > 0) return { keys: undefined, problems };
  if (enc.key === undefined && hash.key === undefined) return { keys: undefined, problems };
  if (enc.key === undefined || hash.key === undefined) {
    return { keys: undefined, problems: [`${ENC} and ${HASH}: set both or neither`] };
  }
  return { keys: Object.freeze({ enc: enc.key, hash: hash.key }), problems };
}

/** After the boot read (D-52 D3): the file paths leave the process environment. */
export function forgetVoucherKeyFiles(env: NodeJS.ProcessEnv): void {
  delete env[ENC];
  delete env[HASH];
}
