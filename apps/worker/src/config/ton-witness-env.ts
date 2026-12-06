import { inspect } from 'node:util';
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

export const TON_WITNESS_HOSTS: ReadonlyMap<string, TonNetwork> = new Map<string, TonNetwork>([
  ['tonapi.io', 'mainnet'],
  ['testnet.tonapi.io', 'testnet'],
]);

export const tonWitnessShape = {
  TON_WITNESS_ENDPOINT: z.string().optional(),
  TON_WITNESS_API_KEY_FILE: z.string().optional(),
} as const;

/** The tonapi key in the frozen config: prints and serializes as a placeholder. */
export class TonWitnessKey {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  /** For tonapi-witness.ts only: the Authorization header of one request. */
  authorizationHeader(): string {
    return `Bearer ${this.#value}`;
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
    return {
      witness: { endpoint: checked.origin, key: new TonWitnessKey(read(file)) },
      problems: [],
    };
  } catch (error) {
    const reason = error instanceof SecretFileError ? error.message : 'cannot be read';
    return { witness: undefined, problems: [`TON_WITNESS_API_KEY_FILE: ${reason}`] };
  }
}
