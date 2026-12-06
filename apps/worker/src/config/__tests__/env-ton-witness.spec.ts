import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { Address } from '@ton/core';
import { tonExpiryWitnessesOf } from '../../ton/ton-factories';
import { TonapiWitness } from '../../ton/tonapi-witness';
import { EnvValidationError, loadEnv } from '../env';
import { SecretFileError } from '../secret-file';
import { TonWitnessKey, tonWitnessSource } from '../ton-witness-env';
import { TEST_ENV_SOURCE } from './test-env';
import { tonLiveSource } from './ton-live-env';

// D-60 (2) second chain source (owner 2026-12-02): TON_WITNESS_ENDPOINT + TON_WITNESS_API_KEY_FILE.
// A live mainnet worker boots only with both; the key is read from its file by a live worker only
// and never printed. No file is touched: an injected reader stands in for the Docker secret.

const KEY = ['witness', 'marker', 'not', 'a', 'key'].join('-');
const read = () => KEY;
const MAINNET_WITNESS = {
  TON_WITNESS_ENDPOINT: 'https://tonapi.io',
  TON_WITNESS_API_KEY_FILE: '/run/secrets/ton_witness_api_key',
};

function problemsOf(source: Record<string, string>): string {
  try {
    loadEnv(source, read);
    return '';
  } catch (error) {
    if (error instanceof EnvValidationError) return error.message;
    throw error;
  }
}

function mainnet(patch: Record<string, string> = {}): Record<string, string> {
  return {
    ...TEST_ENV_SOURCE,
    ...tonLiveSource(),
    FULFILLMENT_DRY_RUN: 'false',
    TON_NETWORK: 'mainnet',
    TON_API_ENDPOINT: 'https://toncenter.com/api/v2/jsonRPC',
    FRAGMENT_PAY_ADDRESSES: new Address(0, randomBytes(32)).toRawString(),
    ...patch,
  };
}

describe('tonWitnessSource', () => {
  it('both or neither; the endpoint is a tonapi origin of TON_NETWORK', () => {
    expect(tonWitnessSource({}, 'mainnet', false, true, read)).toEqual({
      witness: undefined,
      problems: [],
    });
    expect(
      tonWitnessSource({ TON_WITNESS_ENDPOINT: 'https://tonapi.io' }, 'mainnet', false, true, read)
        .problems,
    ).toEqual(['TON_WITNESS_ENDPOINT and TON_WITNESS_API_KEY_FILE: set both or neither']);
    const problem = (endpoint: string, network: 'mainnet' | 'testnet' = 'mainnet') =>
      tonWitnessSource(
        { ...MAINNET_WITNESS, TON_WITNESS_ENDPOINT: endpoint },
        network,
        false,
        true,
        read,
      ).problems;
    expect(problem('http://tonapi.io')).toEqual(['TON_WITNESS_ENDPOINT: must be https']);
    expect(problem('https://tonapi.io/v2')).toEqual([
      'TON_WITNESS_ENDPOINT: the origin only (no path or query)',
    ]);
    expect(problem('https://tonapi.evil.example')).toEqual([
      'TON_WITNESS_ENDPOINT: not a known tonapi host',
    ]);
    expect(problem('https://testnet.tonapi.io')).toEqual([
      'TON_WITNESS_ENDPOINT: serves testnet, TON_NETWORK is mainnet',
    ]);
    expect(problem('https://u:p@tonapi.io')).toEqual([
      'TON_WITNESS_ENDPOINT: no credentials or port',
    ]);
    expect(problem('https://testnet.tonapi.io', 'testnet')).toEqual([]);
  });

  it('the key is read only when asked (a live worker), into a redacting holder', () => {
    const reader = jest.fn(read);
    expect(
      tonWitnessSource(MAINNET_WITNESS, 'mainnet', false, false, reader).witness,
    ).toBeUndefined();
    expect(reader).not.toHaveBeenCalled();
    const { witness } = tonWitnessSource(MAINNET_WITNESS, 'mainnet', false, true, reader);
    expect(witness?.endpoint).toBe('https://tonapi.io');
    expect(witness?.key.authorizationHeader()).toBe(`Bearer ${KEY}`);
    for (const text of [String(witness?.key), JSON.stringify(witness), inspect(witness)]) {
      expect(text).not.toContain(KEY);
    }
    expect(new TonWitnessKey(KEY).toString()).toBe('[redacted]');
  });

  it('a file that cannot be read names the variable, never the path', () => {
    const failing = () => {
      throw new SecretFileError('the file is empty');
    };
    const { problems } = tonWitnessSource(MAINNET_WITNESS, 'mainnet', false, true, failing);
    expect(problems).toEqual(['TON_WITNESS_API_KEY_FILE: the file is empty']);
    expect(problems.join()).not.toContain('/run/secrets');
  });
});

describe('worker env: the witness and the live mainnet boot (D-60 (2))', () => {
  it('without the witness a live mainnet worker still refuses to boot', () => {
    expect(problemsOf(mainnet())).toContain('a second, independent chain source');
  });

  it('with the witness the D-60 (2) refusal is gone and the config holds it', () => {
    expect(problemsOf(mainnet(MAINNET_WITNESS))).not.toContain(
      'a second, independent chain source',
    );
  });

  it('a dry run never reads the key nor builds a witness', () => {
    const reader = jest.fn(read);
    const env = loadEnv({ ...TEST_ENV_SOURCE, ...MAINNET_WITNESS, TON_NETWORK: 'mainnet' }, reader);
    expect(reader).not.toHaveBeenCalled();
    expect(env.TON_WITNESS).toBeUndefined();
    expect(tonExpiryWitnessesOf(env)).toEqual([]);
  });

  it('tonExpiryWitnessesOf: a live worker with the witness gets the tonapi witness', () => {
    const witness = { endpoint: 'https://tonapi.io', key: new TonWitnessKey(KEY) };
    const list = tonExpiryWitnessesOf({ FULFILLMENT_DRY_RUN: false, TON_WITNESS: witness });
    expect(list).toHaveLength(1);
    expect(list[0]).toBeInstanceOf(TonapiWitness);
    expect(tonExpiryWitnessesOf({ FULFILLMENT_DRY_RUN: false, TON_WITNESS: undefined })).toEqual(
      [],
    );
  });
});
