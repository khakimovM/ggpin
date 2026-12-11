import { CONFIRM_RETRY_DELAYS_MS, confirmPaid, readConfirmAnswer } from '../fragment-confirm';
import { FragmentUnavailableError } from '../fragment-api-client';
import { FragmentAdapter } from '../fragment.adapter';
import { REQ_ID, buildAdapter } from './fragment-adapter.fakes';

// Q-3 variant B (owner 2026-12-02): confirmReq after DELIVERED, a few tries, tolerant answer
// reading, never a throw, never anything but a log and the owner hook.

const ok = (body: unknown) => ({ status: 200, body: JSON.stringify(body) });
const request = { fragment: { product: 'STARS', reqId: REQ_ID }, ton: {} };

describe('readConfirmAnswer (tolerant: unknown keys are only counted)', () => {
  it.each([
    [ok({ ok: true }), { kind: 'ACCEPTED', unknownKeys: 0 }],
    [ok({ ok: true, state: 'done', extra: 1 }), { kind: 'ACCEPTED', unknownKeys: 2 }],
    [ok({}), { kind: 'ACCEPTED', unknownKeys: 0 }],
  ])('%j accepted', (raw, answer) => {
    expect(readConfirmAnswer(raw)).toEqual(answer);
  });

  it.each([
    ['an error', ok({ error: 'Access denied' }), 'ERROR "Access denied" keys=[error]'],
    ['ok false', ok({ ok: false, state: 1 }), 'OK_FALSE keys=[ok,state]'],
    ['not an object', ok([1]), 'NOT_OBJECT'],
    ['null', ok(null), 'NOT_OBJECT'],
    ['not JSON', { status: 200, body: '<html>' }, 'NOT_JSON'],
    ['another status', { status: 403, body: '{"ok":true}' }, 'HTTP 403'],
  ])('%s: refused, with a diagnosis', (_, raw, why) => {
    expect(readConfirmAnswer(raw)).toEqual({ kind: 'REFUSED', why });
  });

  it('the diagnosis never carries the body: key names and the error text are cut to a safe charset', () => {
    const raw = ok({
      error: 'x<script>"\n' + 'y'.repeat(200),
      'bad key<>': 1,
      stel_token: 'SECRET-VALUE',
    });
    const answer = readConfirmAnswer(raw);
    expect(answer.kind).toBe('REFUSED');
    const why = answer.kind === 'REFUSED' ? answer.why : '';
    expect(why).not.toContain('SECRET-VALUE');
    expect(why).not.toMatch(/[<>\n]/);
    expect(why).toContain('keys=[error,bad?key??,stel_token]');
    expect(why.length).toBeLessThan(140);
  });
});

describe('confirmPaid', () => {
  it('sends only the recorded confirm_params (id = req_id) as confirmReq on the PAYMENT lane', async () => {
    const sleeps: number[] = [];
    const seen: unknown[] = [];
    const client = {
      call: <A>(
        _spec: unknown,
        method: string,
        fields: unknown,
        lane: string,
        _signal: AbortSignal,
        parse: (raw: { status: number; body: string }) => A,
      ): Promise<A> => {
        seen.push([method, fields, lane]);
        return Promise.resolve(parse(ok({ ok: true })));
      },
    };
    const sleep = (ms: number) => {
      sleeps.push(ms);
      return Promise.resolve();
    };
    await expect(confirmPaid({ client, sleep }, request)).resolves.toEqual({
      kind: 'CONFIRMED',
      unknownKeys: 0,
    });
    expect(seen).toEqual([['confirmReq', { id: REQ_ID }, 'PAYMENT']]);
    expect(sleeps).toEqual([]);
  });

  it('tries again after a refusal or an outage, then FAILED; never throws', async () => {
    const sleeps: number[] = [];
    let n = 0;
    const client = {
      call: <A>(
        _spec: unknown,
        _method: string,
        _fields: unknown,
        _lane: string,
        _signal: AbortSignal,
        parse: (raw: { status: number; body: string }) => A,
      ): Promise<A> => {
        n += 1;
        return n === 1
          ? Promise.reject(new FragmentUnavailableError('BUSY'))
          : Promise.resolve(parse(ok({ error: 'Access denied' })));
      },
    };
    const sleep = (ms: number) => {
      sleeps.push(ms);
      return Promise.resolve();
    };
    const outcome = await confirmPaid({ client, sleep }, request);
    expect(outcome).toEqual({
      kind: 'FAILED',
      tries: [
        'THROW FragmentUnavailableError:BUSY',
        'ERROR "Access denied" keys=[error]',
        'ERROR "Access denied" keys=[error]',
      ],
    });
    expect(n).toBe(CONFIRM_RETRY_DELAYS_MS.length);
    expect(sleeps).toEqual(CONFIRM_RETRY_DELAYS_MS.filter((d) => d > 0));
  });

  it('a thrown error keeps only a cut, safe class and code', async () => {
    const odd = Object.assign(new Error('cookie=stel_ssid=SECRET'), {
      name: 'Odd Error<x>',
      code: 'a b\nSECRET-'.padEnd(80, 'z'),
    });
    const client = { call: () => Promise.reject(odd) };
    const outcome = await confirmPaid({ client, sleep: () => Promise.resolve() }, request);
    const tries = outcome.kind === 'FAILED' ? outcome.tries : [];
    expect(tries).toHaveLength(CONFIRM_RETRY_DELAYS_MS.length);
    expect(tries[0]).toMatch(/^THROW Odd\?Error\?x\?:a\?b\?SECRET-z+$/);
    expect(tries[0]?.length).toBeLessThanOrEqual(6 + 32 + 1 + 32);
    expect(tries.join()).not.toContain('stel_ssid');
  });

  it.each([
    ['no request id', { fragment: { product: 'STARS' } }],
    ['no product', { fragment: { reqId: REQ_ID } }],
    ['not an object', null],
  ])('%s: SKIPPED, nothing called', async (_, req) => {
    const client = { call: jest.fn() };
    await expect(confirmPaid({ client, sleep: () => Promise.resolve() }, req)).resolves.toEqual({
      kind: 'SKIPPED',
    });
    expect(client.call).not.toHaveBeenCalled();
  });
});

describe('FragmentAdapter.afterPaid', () => {
  it('a failure on every try tells the owner hook once and never throws', async () => {
    const built = buildAdapter();
    built.api.fail = new FragmentUnavailableError('BUSY');
    const failed: string[] = [];
    const adapter = new FragmentAdapter({
      client: built.api,
      parser: built.parser,
      sessionHealth: () => Promise.resolve('OK'),
      payAddresses: new Set(),
      linkMinValidityMs: 0,
      hotWalletRaw: null,
      onConfirmFailed: (id) => failed.push(id),
      sleep: () => Promise.resolve(),
    });
    await expect(adapter.afterPaid('cmorder1', request)).resolves.toBeUndefined();
    expect(failed).toEqual(['cmorder1']);
    expect(built.api.methods()).toEqual(['confirmReq', 'confirmReq', 'confirmReq']);
  });
});
