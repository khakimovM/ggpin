import { TonWitnessKey } from '../../config/ton-witness-env';
import {
  controlFailure,
  runControlledWitnessCheck,
  witnessCheckMain,
  type ControlledCheck,
} from '../../ton/ton-witness-check-flow';
import type { WitnessFetch } from '../../ton/tonapi-witness';

// `ton:witness-check`: the negative control inside the CLI (CR M2, SA F-1) and the exit codes
// (CR m4). A random token goes first and must be refused; only then is the real key sent. No
// network: a fake fetch answers per Authorization header; no file: an injected reader.

const KEY = ['check', 'marker', 'not', 'a', 'real', 'tonapi', 'key'].join('-');
const CONTROL = 'c'.repeat(40);
const HEAD = JSON.stringify({ seqno: 41_000_000, gen_utime: 1_765_000_000 });
const base = {
  TON_NETWORK: 'mainnet',
  TON_WITNESS_ENDPOINT: 'https://tonapi.io',
  TON_WITNESS_API_KEY_FILE: '/run/ggpin-witness/key',
};

type Answer = () => Response;
const ok: Answer = () => new Response(HEAD, { status: 200 });
const refused: Answer = () => new Response('', { status: 401 });

/** Answers the control token with `control` and the real key with `key`; records the order. */
function byKey(control: Answer, key: Answer): { fetch: WitnessFetch; sent: string[] } {
  const sent: string[] = [];
  return {
    sent,
    fetch: (_url, init) => {
      const auth = new Headers(init.headers).get('authorization') ?? '';
      sent.push(auth === `Bearer ${KEY}` ? 'key' : auth === `Bearer ${CONTROL}` ? 'control' : '?');
      return Promise.resolve(auth === `Bearer ${KEY}` ? key() : control());
    },
  };
}

const witness = { endpoint: 'https://tonapi.io', key: new TonWitnessKey(KEY) };
const controlled = (fake: { fetch: WitnessFetch }): Promise<ControlledCheck> =>
  runControlledWitnessCheck({ witness, fetch: fake.fetch, controlToken: CONTROL });

describe('runControlledWitnessCheck: the negative control (CR M2, SA F-1)', () => {
  it('control refused, key PASSED -> ok; the control goes first', async () => {
    const fake = byKey(refused, ok);
    const report = await controlled(fake);
    expect(report.ok).toBe(true);
    expect(report.control.verdict).toBe('KEY_REFUSED');
    expect(report.key?.verdict).toBe('PASSED');
    expect(fake.sent).toEqual(['control', 'key']);
  });

  it('a control that is served (200) fails the check and the key is never sent', async () => {
    const fake = byKey(ok, ok);
    const report = await controlled(fake);
    expect(report).toMatchObject({ ok: false, key: null });
    expect(report.control.verdict).toBe('PASSED');
    expect(fake.sent).toEqual(['control']);
  });

  it('a rate-limited control is not a refusal either', async () => {
    const fake = byKey(() => new Response('', { status: 429 }), ok);
    expect((await controlled(fake)).ok).toBe(false);
  });

  it('control refused, key refused -> not ok', async () => {
    const report = await controlled(byKey(refused, refused));
    expect(report.ok).toBe(false);
    expect(report.key?.verdict).toBe('KEY_REFUSED');
  });

  it('without an injected token the control is fresh, of the key length and alphabet (SA I-1)', async () => {
    const tokens: string[] = [];
    const fetch: WitnessFetch = (_url, init) => {
      tokens.push(new Headers(init.headers).get('authorization') ?? '');
      return Promise.resolve(refused());
    };
    await runControlledWitnessCheck({ witness, fetch });
    await runControlledWitnessCheck({ witness, fetch });
    const controls = [tokens[0], tokens[2]];
    for (const t of controls) expect(t).toMatch(new RegExp(`^Bearer [a-z_.=+/-]{${KEY.length}}$`));
    expect(controls[0]).not.toBe(controls[1]);
    expect(controls).not.toContain(`Bearer ${KEY}`);
  });
});

describe('TonWitnessKey.controlToken (SA I-1)', () => {
  it.each([
    ['0123456789abcdef'.repeat(3), /^[0-9a-z]{48}$/],
    ['AbC0123456789xyzAbC0123456789xyz+/==', /^[A-Za-z0-9_.=+/-]{36}$/],
    ['UPPERCASEONLYKEYUPPERCASEONLYKEYAB', /^[A-Z]{34}$/],
  ])('same length, the classes %s uses', (key, shape) => {
    const token = new TonWitnessKey(key).controlToken();
    expect(token).toMatch(shape);
    expect(token).not.toBe(key);
  });

  it('a token equal to the key is drawn again', () => {
    const key = 'a'.repeat(32);
    const picks = [...Array<number>(32).fill(0), ...Array<number>(32).fill(1)];
    const token = new TonWitnessKey(key).controlToken(() => picks.shift() ?? 1);
    expect(token).toBe('b'.repeat(32));
  });
});

describe('controlFailure: STOP (served) vs try again (unavailable)', () => {
  it.each([
    [{ ok: true, status: 200, verdict: 'PASSED' }, 'served'],
    [{ ok: false, status: 200, verdict: 'BAD_ANSWER' }, 'served'],
    [{ ok: false, status: 429, verdict: 'RATE_LIMITED' }, 'unavailable'],
    [{ ok: false, status: 500, verdict: 'HTTP_ERROR' }, 'unavailable'],
    [{ ok: false, status: null, verdict: 'NETWORK' }, 'unavailable'],
    [{ ok: false, status: null, verdict: 'TIMEOUT' }, 'unavailable'],
  ] as const)('%j -> %s', (control, reason) => {
    expect(controlFailure(control)).toBe(reason);
  });
});

describe('witnessCheckMain exit codes and line (CR m4, SA I-4)', () => {
  const run = async (fake: { fetch: WitnessFetch }, env: NodeJS.ProcessEnv = base) => {
    const lines: string[] = [];
    const code = await witnessCheckMain({
      env,
      readSecret: () => KEY,
      execArgv: [],
      fetch: fake.fetch,
      write: (line) => lines.push(line),
      controlToken: CONTROL,
    });
    return { code, lines };
  };

  it('0 only with the control refused and the key PASSED; source printed, key never', async () => {
    const passed = await run(byKey(refused, ok));
    expect(passed).toEqual({
      code: 0,
      lines: ['control=[HTTP 401, KEY_REFUSED] key=[HTTP 200, PASSED] source=staged RESULT=PASSED'],
    });
    const control = await run(byKey(ok, ok));
    expect(control).toEqual({
      code: 1,
      lines: [
        'control=[HTTP 200, PASSED] key=[not sent] source=staged RESULT=CONTROL_FAILED reason=served',
      ],
    });
    const limited = await run(byKey(() => new Response('', { status: 429 }), ok));
    expect(limited.code).toBe(1);
    expect(limited.lines[0]).toContain(
      'control=[HTTP 429, RATE_LIMITED] key=[not sent] source=staged RESULT=CONTROL_FAILED reason=unavailable',
    );
    const wrong = await run(byKey(refused, refused));
    expect(wrong.code).toBe(1);
    expect(wrong.lines[0]).toContain('RESULT=FAILED');
    const secret = await run(byKey(refused, ok), {
      ...base,
      TON_WITNESS_API_KEY_FILE: '/run/secrets/ton_witness_api_key',
    });
    expect(secret.lines[0]).toContain('source=secret RESULT=PASSED');
    const env = await run(byKey(refused, ok), { TON_NETWORK: 'mainnet' });
    expect(env.code).toBe(2);
    expect(env.lines.join()).toContain('both are required');
    for (const line of [passed, control, wrong, secret, env].flatMap((r) => r.lines)) {
      expect(line).not.toContain(KEY);
      expect(line).not.toContain('/run/');
    }
  });
});
