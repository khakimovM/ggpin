import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { inspect } from 'node:util';
import { placeholderReason } from '@repo/shared';
import { z } from 'zod';
import type { TonNetwork } from '../ton/ton-mnemonic';
import { SecretFileError, readSecretFile, type SecretFileReader } from './secret-file';

// D-60 (2) second chain source (owner 2026-12-02, Q-6): tonapi, read by the TON module's EXPIRED
// proof as a TonChainWitness (ton/tonapi-witness.ts). Worker only: the api refuses to boot with
// either variable (WORKER_ONLY_SECRETS), the bankfeed role too (FULFILLMENT_ROLE_SECRETS).
//
// - TON_WITNESS_ENDPOINT: https://tonapi.io (mainnet) or https://testnet.tonapi.io (testnet), the
//   servers of tonapi's OpenAPI spec; nothing else, and it must match TON_NETWORK.
// - TON_WITNESS_API_KEY_FILE: the Docker-secret file holding the tonapi key (sent as
//   `Authorization: Bearer`, TON Console docs). Read only by a live fulfillment worker, never logged.
// Both or neither. A live mainnet worker without them refuses to boot (ton-env-live.ts).
// The key a live worker reads must pass witnessKeyProblem (SA L-1/L-2, p11 audit 2026-12-07): the
// runbook's placeholder (`change-me-<rand>`, SECRETS.md 1-buyruq) and anything the runbook's input
// check refuses (SECRETS-TONAPI.md 3) stop the boot instead of failing every EXPIRED proof later.

export const TON_WITNESS_HOSTS: ReadonlyMap<string, TonNetwork> = new Map<string, TonNetwork>([
  ['tonapi.io', 'mainnet'],
  ['testnet.tonapi.io', 'testnet'],
]);

export const tonWitnessShape = {
  TON_WITNESS_ENDPOINT: z.string().optional(),
  TON_WITNESS_API_KEY_FILE: z.string().optional(),
} as const;

/** The runbook's allowlist (SECRETS-TONAPI.md 3): what a TON Console token is made of. */
export const WITNESS_KEY_CHARS = /^[A-Za-z0-9_.=+/-]+$/;
export const MIN_WITNESS_KEY_LENGTH = 32;

/** The character classes of WITNESS_KEY_CHARS, for the control token. */
const TOKEN_CLASSES = [
  'abcdefghijklmnopqrstuvwxyz',
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  '0123456789',
  '_.=+/-',
] as const;

/** Why a key read from the file cannot be the real tonapi key, or null. Never quotes the key. */
export function witnessKeyProblem(key: string): string | null {
  const placeholder = placeholderReason(key, null);
  if (placeholder !== null) {
    return `${placeholder}; write the real tonapi key (deploy/vps/SECRETS-TONAPI.md 3)`;
  }
  if (!WITNESS_KEY_CHARS.test(key)) return 'holds a character outside [A-Za-z0-9_.=+/-]';
  if (key.length < MIN_WITNESS_KEY_LENGTH) {
    return `is too short (minimum ${MIN_WITNESS_KEY_LENGTH} characters)`;
  }
  return null;
}

/** The tonapi key in the frozen config: prints and serializes as a placeholder. */
export class TonWitnessKey {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  /**
   * The Authorization header of one request: tonapi-witness.ts (the EXPIRED proof) and, when this
   * key is the mainnet tonapi.io one, the live FX source's rates request
   * (pricing-sync/fx-sources/public-rate-clients.ts, K1).
   */
  authorizationHeader(): string {
    return `Bearer ${this.#value}`;
  }

  /** Constant-time: is this key the same text as `other` (trimmed)? Digests keep lengths equal. */
  sameText(other: string): boolean {
    const a = createHash('sha256').update(this.#value).digest();
    const b = createHash('sha256').update(other.trim()).digest();
    return timingSafeEqual(a, b);
  }

  /**
   * The negative control's token (ton:witness-check, p11 SA I-1): random, of this key's length and
   * over the character classes this key uses (lower, upper, digits, the runbook's symbols), so tonapi
   * sees a request shaped like the real one. Never this key.
   */
  controlToken(pick: (max: number) => number = randomInt): string {
    const alphabet = TOKEN_CLASSES.filter((cls) =>
      [...this.#value].some((c) => cls.includes(c)),
    ).join('');
    const chars = alphabet === '' ? TOKEN_CLASSES.join('') : alphabet;
    for (;;) {
      let token = '';
      for (let i = 0; i < this.#value.length; i += 1) token += chars.charAt(pick(chars.length));
      if (token !== this.#value) return token;
    }
  }

  /** Is this key's text another key (FragmentSessionKey.sameAs, itself constant-time)? */
  isTextOf(other: { sameAs(text: string): boolean }): boolean {
    return other.sameAs(this.#value);
  }

  toJSON(): string {
    return '[redacted]';
  }

  toString(): string {
    return '[redacted]';
  }

  [inspect.custom](): string {
    return 'TonWitnessKey([redacted])';
  }
}

/** A secret the tonapi key is compared with: its variable name and its text, when set. */
export type ComparedSecret = readonly [name: string, text: string | undefined];

/** Inline worker.env secrets the tonapi key must differ from (SA I-2): one list for boot and CLI. */
export const WITNESS_COMPARED_ENV = ['TON_API_KEY', 'RESELLER_STARS_API_KEY'] as const;

/** The WITNESS_COMPARED_ENV entries of an env source, as witnessReuseProblems takes them. */
export function comparedEnvSecrets(
  source: Readonly<Record<string, string | undefined>>,
): ComparedSecret[] {
  return WITNESS_COMPARED_ENV.map((name) => [name, source[name]]);
}

/**
 * SA S-3 / I-2 (p11 audit 2026-12-07; the fragment-session-env.ts I-11 pattern): the tonapi key must
 * not be the text of another worker secret (the wallet key, TON_API_KEY, RESELLER_STARS_API_KEY) nor
 * the Fragment session key. A key copied into the wrong secret file would otherwise travel to a
 * third party in every Authorization header. Constant-time; names, never values.
 */
export function witnessReuseProblems(
  key: TonWitnessKey,
  texts: readonly ComparedSecret[],
  fragmentKey: { sameAs(text: string): boolean } | undefined,
): string[] {
  const problems: string[] = [];
  for (const [name, text] of texts) {
    if (text !== undefined && text.trim() !== '' && key.sameText(text)) {
      problems.push(`TON_WITNESS_API_KEY_FILE and ${name}: must be two different keys`);
    }
  }
  if (fragmentKey !== undefined && key.isTextOf(fragmentKey)) {
    problems.push(
      'TON_WITNESS_API_KEY_FILE and FRAGMENT_SESSION_ENC_KEY: must be two different keys',
    );
  }
  return problems;
}

export interface TonWitnessConfig {
  /** The origin (https://<host>), no path. */
  readonly endpoint: string;
  readonly key: TonWitnessKey;
}

export interface TonWitnessSource {
  readonly witness: TonWitnessConfig | undefined;
  readonly problems: readonly string[];
}

type Source = Readonly<Record<string, string | undefined>>;

/** The endpoint's origin, or a problem (https, a tonapi host of TON_NETWORK, no path or query). */
function endpointOf(text: string, network: TonNetwork): { origin?: string; problem?: string } {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { problem: 'TON_WITNESS_ENDPOINT: is not a URL' };
  }
  if (url.protocol !== 'https:') return { problem: 'TON_WITNESS_ENDPOINT: must be https' };
  if (url.username !== '' || url.password !== '' || url.port !== '') {
    return { problem: 'TON_WITNESS_ENDPOINT: no credentials or port' };
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search !== '' || url.hash !== '') {
    return { problem: 'TON_WITNESS_ENDPOINT: the origin only (no path or query)' };
  }
  const served = TON_WITNESS_HOSTS.get(url.hostname);
  if (served === undefined) return { problem: 'TON_WITNESS_ENDPOINT: not a known tonapi host' };
  if (served !== network) {
    return { problem: `TON_WITNESS_ENDPOINT: serves ${served}, TON_NETWORK is ${network}` };
  }
  return { origin: url.origin };
}

/**
 * The witness settings. `readKey`: only a live fulfillment worker opens the key file (a dry run
 * checks the pair and the endpoint, reads nothing). Messages never carry the path or the key.
 */
export function tonWitnessSource(
  source: Source,
  network: TonNetwork,
  production: boolean,
  readKey: boolean,
  read: SecretFileReader = (path) => readSecretFile(path, process.platform, production),
): TonWitnessSource {
  const endpoint = source['TON_WITNESS_ENDPOINT'];
  const file = source['TON_WITNESS_API_KEY_FILE'];
  if (endpoint === undefined && file === undefined) return { witness: undefined, problems: [] };
  if (endpoint === undefined || file === undefined) {
    return {
      witness: undefined,
      problems: ['TON_WITNESS_ENDPOINT and TON_WITNESS_API_KEY_FILE: set both or neither'],
    };
  }
  const checked = endpointOf(endpoint, network);
  if (checked.origin === undefined) {
    return { witness: undefined, problems: [checked.problem ?? 'TON_WITNESS_ENDPOINT: invalid'] };
  }
  if (!readKey) return { witness: undefined, problems: [] };
  try {
    const key = read(file);
    const problem = witnessKeyProblem(key);
    if (problem !== null) {
      return { witness: undefined, problems: [`TON_WITNESS_API_KEY_FILE: the key ${problem}`] };
    }
    return { witness: { endpoint: checked.origin, key: new TonWitnessKey(key) }, problems: [] };
  } catch (error) {
    const reason = error instanceof SecretFileError ? error.message : 'cannot be read';
    return { witness: undefined, problems: [`TON_WITNESS_API_KEY_FILE: ${reason}`] };
  }
}
