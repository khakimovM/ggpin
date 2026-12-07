import { FragmentUnavailableError } from '../fragment-api-client';
import { LOOKUP_SHAPE_LIMIT, LOOKUP_SHAPE_WINDOW_MS, ShapeLatch } from '../fragment-latch';
import {
  HOT_WALLET,
  REQ_ID,
  NO_SIGNAL,
  PAYLOAD_BOC,
  STARS,
  buildAdapter,
  prepareContext,
  type Built,
} from './fragment-adapter.fakes';

// The real adapter's latch (phase 5 S8 round 2, CR #3 / SA M-3, SA L-3): an unknown answer on the
// payment path or a foreign payee closes it at once; unknown LOOKUP answers close it only at
// LOOKUP_SHAPE_LIMIT within LOOKUP_SHAPE_WINDOW_MS. Closed: health DOWN, nothing is asked, the
// owner hook (fragmentAdapterDown) runs once.

const USER = { username: 'synthetic_user' };
const SHAPE = { kind: 'FAILED', failure: 'SHAPE' } as const;

async function lookups(built: Built, count: number, stepMs = 0): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await expect(built.adapter.validateRecipient(STARS, USER, NO_SIGNAL)).resolves.toEqual({
      status: 'UNAVAILABLE',
    });
    built.nowMs += stepMs;
  }
}

async function expectLatched(built: Built): Promise<void> {
  await expect(built.adapter.health()).resolves.toBe('DOWN');
  const calls = built.api.calls.length;
  await expect(built.adapter.validateRecipient(STARS, USER, NO_SIGNAL)).resolves.toEqual({
    status: 'UNAVAILABLE',
  });
  await expect(built.adapter.prepare(prepareContext())).rejects.toBeInstanceOf(
    FragmentUnavailableError,
  );
  expect(built.api.calls).toHaveLength(calls);
}

describe('FragmentAdapter latch: LOOKUP answers never close it (stage 2 fix, SA M-1)', () => {
  it('many unknown lookups, one or many usernames: UNAVAILABLE each, the adapter stays UP', async () => {
    const built = buildAdapter();
    built.parser.searchAnswer = SHAPE;
    await lookups(built, LOOKUP_SHAPE_LIMIT * 3, 1_000);
    for (let i = 0; i < LOOKUP_SHAPE_LIMIT * 2; i += 1) {
      await expect(
        built.adapter.validateRecipient(STARS, { username: `odd_user_${String(i)}` }, NO_SIGNAL),
      ).resolves.toEqual({ status: 'UNAVAILABLE' });
    }
    await expect(built.adapter.health()).resolves.toBe('OK');
    expect(built.latches).toEqual([]);
  });

  it('a parse throw on a lookup counts as an unknown answer (CR #7) and does not latch', async () => {
    const built = buildAdapter();
    built.parser.search = () => {
      throw new Error('the parser broke');
    };
    await lookups(built, LOOKUP_SHAPE_LIMIT * 2);
    expect(built.latches).toEqual([]);
  });

  it('distinct usernames are counted in the window, a repeat once, old ones age out', () => {
    let now = 0;
    const latch = new ShapeLatch(
      () => now,
      () => undefined,
    );
    expect(latch.lookupShape('a')).toBe(1);
    expect(latch.lookupShape('a')).toBe(1);
    expect(latch.lookupShape('b')).toBe(2);
    now += LOOKUP_SHAPE_WINDOW_MS;
    expect(latch.lookupShape('c')).toBe(1);
    expect(latch.closed).toBe(false);
  });

  it('a known failure (SESSION, BUSY) is not counted', async () => {
    const built = buildAdapter();
    built.parser.searchAnswer = { kind: 'FAILED', failure: 'BUSY' };
    await lookups(built, LOOKUP_SHAPE_LIMIT * 2);
    expect(built.latches).toEqual([]);
  });
});

describe('FragmentAdapter latch: the payment path closes it at once', () => {
  it('an unknown init answer: ADAPTER_DOWN (transient), latched SHAPE', async () => {
    const built = buildAdapter();
    built.parser.initAnswer = SHAPE;
    await expect(built.adapter.prepare(prepareContext())).rejects.toBeInstanceOf(
      FragmentUnavailableError,
    );
    expect(built.latches).toEqual(['SHAPE']);
    await expectLatched(built);
  });

  it('a parse throw on the link: the same (CR #7)', async () => {
    const built = buildAdapter();
    built.parser.link = () => {
      throw new Error('the parser broke');
    };
    await expect(built.adapter.prepare(prepareContext())).rejects.toBeInstanceOf(
      FragmentUnavailableError,
    );
    expect(built.latches).toEqual(['SHAPE']);
  });

  it('a payee outside FRAGMENT_PAY_ADDRESSES: REFUSED PAYEE and latched PAYEE (SA L-3)', async () => {
    const built = buildAdapter();
    built.parser.linkAnswer = {
      kind: 'OK',
      from: HOT_WALLET,
      confirmId: REQ_ID,
      validUntilSec: built.nowMs / 1_000 + 600,
      messages: [
        { address: `0:${'e'.repeat(64)}`, amountNano: 250_000_000n, payloadBoc: PAYLOAD_BOC },
      ],
    };
    await expect(built.adapter.prepare(prepareContext())).resolves.toMatchObject({
      status: 'REFUSED',
      code: 'PAYEE',
    });
    expect(built.latches).toEqual(['PAYEE']);
    await expectLatched(built);
  });

  it('other refusals (KYC, an amount mismatch) do not latch', async () => {
    const built = buildAdapter();
    built.parser.initAnswer = { kind: 'FAILED', failure: 'KYC' };
    await expect(built.adapter.prepare(prepareContext())).resolves.toMatchObject({ code: 'KYC' });
    built.parser.initAnswer = { kind: 'OK', reqId: 'req_synthetic_1', amountNano: 1n };
    await expect(built.adapter.prepare(prepareContext())).resolves.toMatchObject({
      code: 'AMOUNT_MISMATCH',
    });
    expect(built.latches).toEqual([]);
    await expect(built.adapter.health()).resolves.toBe('OK');
  });
});
