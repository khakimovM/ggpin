import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { Address } from '@ton/core';
import { tonExpiryWitnessesOf } from '../../ton/ton-factories';
import { TonapiWitness } from '../../ton/tonapi-witness';
import { EnvValidationError, loadEnv } from '../env';
import { SecretFileError } from '../secret-file';
import {
  MIN_WITNESS_KEY_LENGTH,
  TonWitnessKey,
  WITNESS_KEY_CHARS,
  tonWitnessSource,
  witnessKeyProblem,
} from '../ton-witness-env';
import { PRODUCTION_KEY_PATH, STAGED_KEY_DIR } from '../ton-witness-cli-env';
import { TEST_ENV_SOURCE } from './test-env';
import { tonLiveSource } from './ton-live-env';

// D-60 (2) second chain source (owner 2026-12-02): TON_WITNESS_ENDPOINT + TON_WITNESS_API_KEY_FILE.
// A live mainnet worker boots only with both; the key is read from its file by a live worker only
// and never printed. No file is touched: an injected reader stands in for the Docker secret.

// 32+ characters of the runbook's allowlist: the shape witnessKeyProblem accepts.
const KEY = ['witness', 'marker', 'not', 'a', 'real', 'tonapi', 'key'].join('-');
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

describe('the tonapi key a live worker reads (SA L-1/L-2)', () => {
  // The runbook's placeholder shape (SECRETS.md 1-buyruq): change-me-<32 hex>.
  const PLACEHOLDER = `change-me-${randomBytes(16).toString('hex')}`;

  it('witnessKeyProblem: placeholders, foreign characters and short keys; never the key', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      [PLACEHOLDER, 'placeholder (starts with "change-me")'],
      [`<${'k'.repeat(40)}>`, 'placeholder (wrapped in <...>)'],
      [`${'k'.repeat(40)} tail`, 'outside [A-Za-z0-9_.=+/-]'],
      [`${'k'.repeat(40)}é`, 'outside [A-Za-z0-9_.=+/-]'],
      ['k'.repeat(31), 'too short (minimum 32 characters)'],
    ];
    for (const [key, reason] of cases) {
      const problem = witnessKeyProblem(key);
      expect(problem).toContain(reason);
      expect(problem).not.toContain(key);
    }
    expect(witnessKeyProblem(KEY)).toBeNull();
    expect(witnessKeyProblem(randomBytes(48).toString('base64'))).toBeNull();
    expect(witnessKeyProblem('AZaz09_.=+/-'.repeat(3))).toBeNull();
  });

  it('a live mainnet worker refuses to boot with the placeholder; the message has no value', () => {
    const message = problemsOf(mainnet(MAINNET_WITNESS));
    expect(message).not.toContain('TON_WITNESS_API_KEY_FILE');
    let refused = '';
    try {
      loadEnv(mainnet(MAINNET_WITNESS), () => PLACEHOLDER);
    } catch (error) {
      if (!(error instanceof EnvValidationError)) throw error;
      refused = error.message;
    }
    expect(refused).toContain('TON_WITNESS_API_KEY_FILE: the key is a placeholder');
    expect(refused).not.toContain(PLACEHOLDER);
    expect(refused).not.toContain('/run/secrets');
  });

  it('a dry run boots with the placeholder file: it never reads it', () => {
    const reader = jest.fn(() => PLACEHOLDER);
    const source = { ...TEST_ENV_SOURCE, ...MAINNET_WITNESS, TON_NETWORK: 'mainnet' };
    expect(() => loadEnv(source, reader)).not.toThrow();
    expect(reader).not.toHaveBeenCalled();
  });
});

describe('the tonapi key is not another worker key (SA S-3)', () => {
  const refusal = (pick: (source: Record<string, string>) => string): string => {
    const source = mainnet(MAINNET_WITNESS);
    try {
      loadEnv(source, () => pick(source));
      return '';
    } catch (error) {
      if (!(error instanceof EnvValidationError)) throw error;
      return error.message;
    }
  };

  it('the wallet key copied into the tonapi file stops a live boot; no value printed', () => {
    let wallet = '';
    const message = refusal((s) => (wallet = s['WALLET_ENC_KEY'] ?? ''));
    expect(message).toContain('TON_WITNESS_API_KEY_FILE and WALLET_ENC_KEY: must be two');
    expect(message).not.toContain(wallet);
  });

  it('the Fragment session key copied into the tonapi file stops a live boot', () => {
    const message = refusal((s) => s['FRAGMENT_SESSION_ENC_KEY'] ?? '');
    expect(message).toContain('TON_WITNESS_API_KEY_FILE and FRAGMENT_SESSION_ENC_KEY: must be two');
  });

  it('SA I-2: TON_API_KEY or RESELLER_STARS_API_KEY equal to the tonapi key stops a live boot', () => {
    for (const name of ['TON_API_KEY', 'RESELLER_STARS_API_KEY']) {
      let message = '';
      try {
        loadEnv(mainnet({ ...MAINNET_WITNESS, [name]: KEY }), read);
      } catch (error) {
        if (!(error instanceof EnvValidationError)) throw error;
        message = error.message;
      }
      expect(message).toContain(`TON_WITNESS_API_KEY_FILE and ${name}: must be two different keys`);
      expect(message).not.toContain(KEY);
    }
  });

  it('a distinct key passes; sameText is exact on the trimmed text', () => {
    expect(refusal(() => KEY)).not.toContain('must be two different keys');
    const key = new TonWitnessKey(KEY);
    expect(key.sameText(` ${KEY}\n`)).toBe(true);
    expect(key.sameText(`${KEY}x`)).toBe(false);
  });
});

describe('the runbook input check equals the boot check (CR m4)', () => {
  const runbook = readFileSync(
    join(__dirname, '..', '..', '..', '..', '..', 'deploy', 'vps', 'SECRETS-TONAPI.md'),
    'utf8',
  );

  it('the same character class and minimum length in SECRETS-TONAPI.md 3a', () => {
    const cls = /^\^\[([^\]]+)\]\+\$$/.exec(WITNESS_KEY_CHARS.source)?.[1];
    expect(cls).toBe('A-Za-z0-9_.=+/-');
    expect(runbook).toContain(`*[!${cls ?? ''}]*`);
    expect(runbook).toContain(`[ "\${#k}" -ge ${MIN_WITNESS_KEY_LENGTH} ]`);
    expect(runbook).toContain('export LC_ALL=C');
    expect(runbook).toContain('[Cc][Hh][Aa][Nn][Gg][Ee]-[Mm][Ee]*');
  });

  it('3a stages, 3b mounts the staged key where the CLI accepts it and moves it only on PASSED', () => {
    expect(runbook).toContain('-v "$1:/run/ggpin-witness/key:ro"');
    expect(runbook).toContain('-e TON_WITNESS_API_KEY_FILE=/run/ggpin-witness/key');
    expect(PRODUCTION_KEY_PATH.test('/run/ggpin-witness/key')).toBe(true);
    expect('/run/ggpin-witness/key'.startsWith(STAGED_KEY_DIR)).toBe(true);
    expect(runbook).toContain('n=/etc/ggpin/secrets/.ton_witness_api_key.next');
    expect(runbook).toContain(`[ "$ok" = 1 ]' && echo "staged: OK"`);
    expect(runbook).toContain('out=$(wcheck "$N" 2>&1); rc=$?');
    expect(runbook).toContain(
      `if [ "$rc" -eq 0 ] && printf '%s' "$out" | grep -q 'source=staged RESULT=PASSED'; then sudo mv -f "$N"`,
    );
    expect(runbook).toContain('else sudo rm -f "$N"');
    expect(runbook).toContain('STOP: staged fayl yo‘q — 3a dan boshlang');
    expect(runbook).toContain('grep -rEin "^[^#]*(log_input|log_output)"');
    expect(runbook).toContain('pam_tty_audit');
    expect(runbook).toContain('DAVOM ETMANG" >&2; exit 1;');
  });
});
