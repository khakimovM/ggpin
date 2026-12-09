import { Address } from '@ton/core';
import { runInNewContext } from 'node:vm';
import { TonWitnessKey } from '../../config/ton-witness-env';
import { isFetchTimeout } from '../fetch-timeout';
import { TonGatewayError } from '../ton-gateway';
import { runWitnessCheck } from '../ton-witness-check-flow';
import { TonapiWitness, type WitnessFetch } from '../tonapi-witness';

// The one timeout test of the witness fetches (tonapi-witness.ts and ton-witness-check-flow.ts had
// a copy each that demanded `instanceof Error`). The errors here are the REAL ones: the reason of
// an `AbortSignal.timeout` and of an aborted controller (DOMException 'TimeoutError' /
// 'AbortError'), and a fake fetch that rejects with its signal's reason the way undici does.

const witness = {
  endpoint: 'https://tonapi.io',
  key: new TonWitnessKey(['synthetic', 'witness', 'key', '0000'].join('-')),
};

/** The reason a real `AbortSignal.timeout(1)` aborts with. */
async function timeoutReason(): Promise<unknown> {
  const signal = AbortSignal.timeout(1);
  await new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
  return signal.reason;
}

/** A fetch that never answers and rejects with its signal's reason once the signal aborts. */
const hanging: WitnessFetch = (_url, init) =>
  new Promise<Response>((_resolve, reject) => {
    const signal = init.signal;
    if (signal === null || signal === undefined) return;
    signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
  });

describe('isFetchTimeout', () => {
  it("AbortSignal.timeout's real reason: a DOMException named TimeoutError", async () => {
    const reason = await timeoutReason();
    expect(reason).toMatchObject({ name: 'TimeoutError' });
    expect(isFetchTimeout(reason)).toBe(true);
  });

  it("an aborted controller's real reason: AbortError", () => {
    const controller = new AbortController();
    controller.abort();
    expect(controller.signal.reason).toMatchObject({ name: 'AbortError' });
    expect(isFetchTimeout(controller.signal.reason)).toBe(true);
  });

  it('an error of another realm, where `instanceof Error` is false, is still read by name', () => {
    const foreign: unknown = runInNewContext(
      "Object.assign(new Error('t'), { name: 'TimeoutError' })",
    );
    expect(foreign instanceof Error).toBe(false);
    expect(isFetchTimeout(foreign)).toBe(true);
  });

  it('nothing else: a network TypeError, other names, non-objects', () => {
    expect(isFetchTimeout(new TypeError('fetch failed'))).toBe(false);
    expect(isFetchTimeout(Object.assign(new Error('x'), { name: 'TimeoutErr' }))).toBe(false);
    expect(isFetchTimeout({ name: 42 })).toBe(false);
    expect(isFetchTimeout('TimeoutError')).toBe(false);
    expect(isFetchTimeout(null)).toBe(false);
    expect(isFetchTimeout(undefined)).toBe(false);
  });
});

describe('the witness fetches file a real timeout as TIMEOUT', () => {
  it('ton:witness-check: TIMEOUT, status null', async () => {
    await expect(runWitnessCheck({ witness, fetch: hanging, timeoutMs: 20 })).resolves.toEqual({
      ok: false,
      status: null,
      verdict: 'TIMEOUT',
    });
  });

  it('TonapiWitness: a TonGatewayError TIMEOUT', async () => {
    const w = new TonapiWitness({ witness, fetch: hanging, timeoutMs: 20 });
    const error: unknown = await w
      .getAccountState(Address.parse(`0:${'ab'.repeat(32)}`))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TonGatewayError);
    expect(error).toMatchObject({ reason: 'TIMEOUT' });
  });
});
