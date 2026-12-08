import { EnvValidationError } from '../../config/env';
import { SecretFileError } from '../../config/secret-file';
import { loadTonWitnessCheckEnv } from '../../config/ton-witness-cli-env';
import { TonWitnessKey } from '../../config/ton-witness-env';
import {
  WITNESS_CHECK_PATH,
  runWitnessCheck,
  witnessCheckLine,
} from '../../ton/ton-witness-check-flow';
import type { WitnessFetch } from '../../ton/tonapi-witness';

// `ton:witness-check` (SA L-3): one GET of tonapi's masterchain head with the key; status and
// verdict only. No network: every answer comes from a fake fetch, no file: an injected reader.

const KEY = ['check', 'marker', 'not', 'a', 'real', 'tonapi', 'key'].join('-');
const witness = { endpoint: 'https://tonapi.io', key: new TonWitnessKey(KEY) };
const HEAD = JSON.stringify({ seqno: 41_000_000, gen_utime: 1_765_000_000 });

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function fakeFetch(answer: () => Response): { fetch: WitnessFetch; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(answer());
    },
  };
}

const check = (answer: () => Response) => {
  const fake = fakeFetch(answer);
  return { fake, run: runWitnessCheck({ witness, fetch: fake.fetch }) };
};

const failing =
  (error: Error): WitnessFetch =>
  () =>
    Promise.reject(error);

const timeoutError = () => Object.assign(new Error('t'), { name: 'TimeoutError' });

describe('runWitnessCheck', () => {
  it('PASSED: one GET of the masterchain head with the key as a Bearer header', async () => {
    const { fake, run } = check(() => new Response(HEAD, { status: 200 }));
    const report = await run;
    expect(report).toEqual({ ok: true, status: 200, verdict: 'PASSED' });
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0];
    expect(call?.url).toBe(`https://tonapi.io${WITNESS_CHECK_PATH}`);
    expect(call?.init.method).toBe('GET');
    expect(call?.init.redirect).toBe('error');
    expect(new Headers(call?.init.headers).get('authorization')).toBe(`Bearer ${KEY}`);
  });

  it.each([
    [401, 'KEY_REFUSED'],
    [403, 'KEY_REFUSED'],
    [429, 'RATE_LIMITED'],
    [500, 'HTTP_ERROR'],
    [302, 'HTTP_ERROR'],
  ] as const)('HTTP %i -> %s, not ok', async (status, verdict) => {
    const { run } = check(() => new Response('{"error":"x"}', { status }));
    expect(await run).toEqual({ ok: false, status, verdict });
  });

  it('a 200 that is not a masterchain head proves nothing (BAD_ANSWER)', async () => {
    for (const body of ['<html>portal</html>', '{"seqno":"x"}', 'x'.repeat(70_000)]) {
      const { run } = check(() => new Response(body, { status: 200 }));
      expect(await run).toEqual({ ok: false, status: 200, verdict: 'BAD_ANSWER' });
    }
  });

  it('no answer: NETWORK or TIMEOUT, status null', async () => {
    expect(await runWitnessCheck({ witness, fetch: failing(timeoutError()) })).toEqual({
      ok: false,
      status: null,
      verdict: 'TIMEOUT',
    });
    expect(await runWitnessCheck({ witness, fetch: failing(new TypeError('x')) })).toEqual({
      ok: false,
      status: null,
      verdict: 'NETWORK',
    });
  });

  it('CR n3: a body that times out while being read is TIMEOUT, not BAD_ANSWER', async () => {
    const stalled = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.error(timeoutError()),
    });
    const { run } = check(() => new Response(stalled, { status: 200 }));
    expect(await run).toEqual({ ok: false, status: 200, verdict: 'TIMEOUT' });
  });

  it('the printed line holds the status and the verdict only, never the key or the body', () => {
    const lines = [
      witnessCheckLine({ ok: true, status: 200, verdict: 'PASSED' }),
      witnessCheckLine({ ok: false, status: 401, verdict: 'KEY_REFUSED' }),
      witnessCheckLine({ ok: false, status: null, verdict: 'NETWORK' }),
    ];
    expect(lines).toEqual(['HTTP 200, PASSED', 'HTTP 401, KEY_REFUSED', 'no HTTP answer, NETWORK']);
    for (const line of lines) expect(line).not.toContain(KEY);
  });
});

const FILE = '/run/secrets/ton_witness_api_key';
const STAGED = '/run/ggpin-witness/key';
const base = {
  TON_NETWORK: 'mainnet',
  TON_WITNESS_ENDPOINT: 'https://tonapi.io',
  TON_WITNESS_API_KEY_FILE: FILE,
};

function problems(
  source: NodeJS.ProcessEnv,
  read: (p: string) => string = () => KEY,
  argv: string[] = [],
): string {
  try {
    loadTonWitnessCheckEnv(source, read, argv);
    return '';
  } catch (error) {
    if (error instanceof EnvValidationError) return error.message;
    throw error;
  }
}

describe('loadTonWitnessCheckEnv', () => {
  it('reads the key file like a live worker, into the redacting holder', () => {
    const read = jest.fn(() => KEY);
    const loaded = loadTonWitnessCheckEnv(base, read, []);
    expect(read).toHaveBeenCalledWith(FILE);
    expect(loaded.witness.endpoint).toBe('https://tonapi.io');
    expect(loaded.witness.key.authorizationHeader()).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(loaded)).not.toContain(KEY);
  });

  it('SA I-4: the source is staged for the 3b mount, secret for the Docker secret, no path', () => {
    expect(loadTonWitnessCheckEnv(base, () => KEY, []).source).toBe('secret');
    const staged = { ...base, TON_WITNESS_API_KEY_FILE: STAGED };
    expect(loadTonWitnessCheckEnv(staged, () => KEY, []).source).toBe('staged');
    const dev = { ...base, TON_WITNESS_API_KEY_FILE: '/tmp/k' };
    expect(loadTonWitnessCheckEnv(dev, () => KEY, []).source).toBe('other');
  });

  it('refuses the runbook placeholder, naming the variable, never the value or the path', () => {
    const placeholder = `change-me-${'0'.repeat(32)}`;
    const message = problems(base, () => placeholder);
    expect(message).toContain('TON_WITNESS_API_KEY_FILE: the key is a placeholder');
    expect(message).not.toContain(placeholder);
    expect(message).not.toContain(FILE);
  });

  it('needs both variables and a tonapi endpoint of TON_NETWORK', () => {
    expect(
      problems({ TON_NETWORK: 'mainnet', TON_WITNESS_ENDPOINT: 'https://tonapi.io' }),
    ).toContain('both are required');
    expect(problems({ ...base, TON_NETWORK: 'testnet' })).toContain(
      'TON_WITNESS_ENDPOINT: serves mainnet, TON_NETWORK is testnet',
    );
    expect(problems({ ...base, TON_NETWORK: 'devnet' })).toContain('TON_NETWORK: must be');
  });

  it('SA I-3: in production the key file is /run/secrets/<name> or the staged mount only', () => {
    const prod = { ...base, NODE_ENV: 'production' };
    expect(problems(prod)).toBe('');
    expect(problems({ ...prod, TON_WITNESS_API_KEY_FILE: STAGED })).toBe('');
    for (const path of [
      '/etc/ggpin/secrets/x',
      '/run/secrets/../x',
      '/run/ggpin-witness/a/b',
      '/run/ggpin-witness/./key',
      '/run/secrets//ton_witness_api_key',
      'key',
    ]) {
      expect(problems({ ...prod, TON_WITNESS_API_KEY_FILE: path })).toContain(
        'in production only /run/secrets/<name> or /run/ggpin-witness/<name>',
      );
    }
  });

  it('SA S-4: proxy/TLS env and node flags are refused before anything is read', () => {
    const read = jest.fn(() => KEY);
    expect(problems({ ...base, HTTPS_PROXY: 'http://p.invalid:1' }, read)).toContain(
      'HTTPS_PROXY is set: refused for the witness check',
    );
    expect(problems({ ...base, NODE_TLS_REJECT_UNAUTHORIZED: '0' }, read)).toContain(
      'refused for the witness check',
    );
    expect(problems(base, read, ['--use-system-ca'])).toContain('--use-system-ca is set');
    expect(problems(base, read, ['--openssl-config=/x.cnf'])).toContain('--openssl-config is set');
    expect(read).not.toHaveBeenCalled();
  });

  it('SA S-3: the tonapi key equal to the wallet or Fragment key file is refused', () => {
    const files = {
      ...base,
      WALLET_ENC_KEY_FILE: '/run/secrets/wallet_enc_key',
      FRAGMENT_SESSION_ENC_KEY_FILE: '/run/secrets/fragment_session_enc_key',
    };
    const other = 'another-key-of-the-runbook-allowlist-0123';
    const reader = (same: string) => (path: string) =>
      path === same || path === FILE ? KEY : other;
    expect(problems(files, reader('none'))).toBe('');
    expect(problems(files, reader('/run/secrets/wallet_enc_key'))).toContain(
      'TON_WITNESS_API_KEY_FILE and WALLET_ENC_KEY: must be two different keys',
    );
    const fragment = problems(files, reader('/run/secrets/fragment_session_enc_key'));
    expect(fragment).toContain('and FRAGMENT_SESSION_ENC_KEY: must be two different keys');
    expect(fragment).not.toContain(KEY);
  });

  it('SA I-2: TON_API_KEY or RESELLER_STARS_API_KEY equal to the tonapi key is refused', () => {
    for (const name of ['TON_API_KEY', 'RESELLER_STARS_API_KEY']) {
      const message = problems({ ...base, [name]: KEY });
      expect(message).toContain(`TON_WITNESS_API_KEY_FILE and ${name}: must be two different keys`);
      expect(message).not.toContain(KEY);
    }
    expect(problems({ ...base, TON_API_KEY: 'a-different-toncenter-key-0123456789' })).toBe('');
  });

  it('CR minor: a compared key file that cannot be read stops the check (exit 2), no path', () => {
    const files = { ...base, WALLET_ENC_KEY_FILE: '/run/secrets/wallet_enc_key' };
    const read = (path: string): string => {
      if (path === FILE) return KEY;
      throw new SecretFileError('owner differs');
    };
    const message = problems(files, read);
    expect(message).toContain(
      'WALLET_ENC_KEY_FILE: owner differs (needed to compare it with the tonapi key)',
    );
    expect(message).not.toContain('/run/secrets/wallet_enc_key');
    const generic = problems(files, (path) => {
      if (path === FILE) return KEY;
      throw new Error('/run/secrets/wallet_enc_key: EACCES');
    });
    expect(generic).toContain('WALLET_ENC_KEY_FILE: cannot be read');
    expect(generic).not.toContain('EACCES');
  });
});
