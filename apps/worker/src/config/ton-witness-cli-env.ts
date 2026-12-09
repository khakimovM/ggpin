import { posix } from 'node:path';
import { z } from 'zod';
import { EnvValidationError } from './env';
import { networkEnvRefusals, networkFlagRefusals } from './network-env';
import { SecretFileError, readSecretFile, type SecretFileReader } from './secret-file';
import {
  tonWitnessSource,
  witnessReuseProblems,
  comparedEnvSecrets,
  type ComparedSecret,
  type TonWitnessConfig,
} from './ton-witness-env';

/**
 * Which mount the checked key was read from (SA I-4), printed without the path: `staged` — the check
 * mount under /run/ggpin-witness/ (SECRETS-TONAPI.md 3b mounts only the 3a staged file there),
 * `secret` — the worker's Docker secret under /run/secrets/ (the live key, used by the diagnostic
 * run of §2), `other` — a dev path. It names the mount, not the host file: the runbook decides what
 * it mounts, and 3b moves a key only on `source=staged`.
 */
export type WitnessKeySource = 'staged' | 'secret' | 'other';

export interface WitnessCheckEnv {
  readonly witness: TonWitnessConfig;
  readonly source: WitnessKeySource;
}

/** The check mount of SECRETS-TONAPI.md 3b (the 3a staged file, read-only). */
export const STAGED_KEY_DIR = '/run/ggpin-witness/';

const networkSchema = z.enum(['testnet', 'mainnet']).default('testnet');

/**
 * Where a production check may read the key (SA I-3): the worker's Docker secret, or the STAGED key
 * the runbook mounts read-only at /run/ggpin-witness/key (SECRETS-TONAPI.md 3b). One path segment,
 * no `..`, nothing else.
 */
export const PRODUCTION_KEY_PATH = /^\/run\/(secrets|ggpin-witness)\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** The key files the tonapi key must differ from (SA S-3), and the key each one holds. */
const COMPARED_KEY_FILES = [
  ['WALLET_ENC_KEY_FILE', 'WALLET_ENC_KEY'],
  ['FRAGMENT_SESSION_ENC_KEY_FILE', 'FRAGMENT_SESSION_ENC_KEY'],
] as const;

/**
 * What `ton:witness-check` needs and nothing else (SA L-3): TON_NETWORK (testnet by default, like
 * the worker), TON_WITNESS_ENDPOINT and the key from TON_WITNESS_API_KEY_FILE, read and checked
 * exactly as a live worker does (tonWitnessSource with readKey: a `change-me-*` placeholder is
 * refused here too). Also like a live worker: proxy/TLS-weakening env and node flags are refused
 * (SA S-4), and the key must not be the text of another worker secret (SA S-3 / I-2): the wallet
 * and Fragment key files, TON_API_KEY and RESELLER_STARS_API_KEY.
 * In the keytool container compose mounts both and names them in *_FILE, so both are compared
 * (constant-time); a variable that is not set (a dev shell) is skipped. Messages name variables,
 * never a path or a key.
 */
export function loadTonWitnessCheckEnv(
  source: NodeJS.ProcessEnv = process.env,
  readSecret?: SecretFileReader,
  execArgv: readonly string[] = process.execArgv,
): WitnessCheckEnv {
  const clean = Object.fromEntries(
    Object.entries(source).filter(([, v]) => v !== undefined && v.trim() !== ''),
  );
  const production = clean.NODE_ENV === 'production';
  const read: SecretFileReader =
    readSecret ?? ((path) => readSecretFile(path, process.platform, production));
  const refusals = [...networkEnvRefusals(clean), ...networkFlagRefusals(clean, execArgv)];
  if (refusals.length > 0) {
    throw new EnvValidationError(refusals.map((r) => `${r}: refused for the witness check`));
  }
  const network = networkSchema.safeParse(clean.TON_NETWORK);
  if (!network.success) throw new EnvValidationError(['TON_NETWORK: must be testnet or mainnet']);
  const file = clean.TON_WITNESS_API_KEY_FILE;
  if (clean.TON_WITNESS_ENDPOINT === undefined || file === undefined) {
    throw new EnvValidationError([
      'TON_WITNESS_ENDPOINT and TON_WITNESS_API_KEY_FILE: both are required for the check',
    ]);
  }
  // SA I-6: the path is taken as written only if normalizing changes nothing (no `.`, `//`, `..`).
  if (production && (posix.normalize(file) !== file || !PRODUCTION_KEY_PATH.test(file))) {
    throw new EnvValidationError([
      'TON_WITNESS_API_KEY_FILE: in production only /run/secrets/<name> or /run/ggpin-witness/<name>',
    ]);
  }
  const { witness, problems } = tonWitnessSource(clean, network.data, production, true, read);
  if (witness === undefined) {
    throw new EnvValidationError(problems.length > 0 ? problems : ['TON_WITNESS: not configured']);
  }
  const compared: ComparedSecret[] = comparedEnvSecrets(clean);
  const unreadable: string[] = [];
  for (const [fileName, keyName] of COMPARED_KEY_FILES) {
    const path = clean[fileName];
    if (path === undefined) continue;
    try {
      compared.push([keyName, read(path)]);
    } catch (error) {
      const reason = error instanceof SecretFileError ? error.message : 'cannot be read';
      unreadable.push(`${fileName}: ${reason} (needed to compare it with the tonapi key)`);
    }
  }
  const reuse = [...unreadable, ...witnessReuseProblems(witness.key, compared, undefined)];
  if (reuse.length > 0) throw new EnvValidationError(reuse);
  const keySource: WitnessKeySource = file.startsWith(STAGED_KEY_DIR)
    ? 'staged'
    : file.startsWith('/run/secrets/')
      ? 'secret'
      : 'other';
  return { witness, source: keySource };
}
