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
    ['an error', ok({ error: 'Access denied' })],
    ['ok false', ok({ ok: false })],
    ['not an object', ok([1])],
    ['null', ok(null)],
    ['not JSON', { status: 200, body: '<html>' }],
    ['another status', { status: 403, body: '{"ok":true}' }],
  ])('%s: refused', (_, raw) => {
    expect(readConfirmAnswer(raw)).toEqual({ kind: 'REFUSED' });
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
    expect(outcome).toEqual({ kind: 'FAILED' });
    expect(n).toBe(CONFIRM_RETRY_DELAYS_MS.length);
    expect(sleeps).toEqual(CONFIRM_RETRY_DELAYS_MS.filter((d) => d > 0));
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
