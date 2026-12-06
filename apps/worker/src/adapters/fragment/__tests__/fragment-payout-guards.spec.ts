import { ADAPTER_CALL_TIMEOUT_MS, AdapterTransientError } from '../../fulfillment-adapter';
import { FragmentUnavailableError } from '../fragment-api-client';
import { LINK_MAX_VALIDITY_SEC } from '../fragment-payout-link';
import { FRAGMENT_PREPARE_TIMEOUT_MS } from '../fragment.adapter';
import {
  HOT_WALLET,
  REQ_ID,
  LINK_MIN_VALIDITY_MS,
  LINK_VALID_UNTIL,
  NOW_MS,
  NO_SIGNAL,
  PAYEE,
  PAYLOAD_BOC,
  STARS,
  buildAdapter,
  prepareContext,
} from './fragment-adapter.fakes';

// S8 round 2 guards of `prepare` (CR #4 part, #7, #11, SA L-2, the parser item 2): the init price
// is required, the link deadline is a plausible unix time, the minimum validity is a boundary, a
// stale hash is asked again once, and both deadlines (prepare, validate) bound the calls.

const NOW_SEC = NOW_MS / 1_000;
const message = { address: PAYEE, amountNano: 250_000_000n, payloadBoc: PAYLOAD_BOC };

afterEach(() => jest.restoreAllMocks());

describe('prepare: the answers that must be there (SHAPE, latched)', () => {
  it('an init answer without its price: SHAPE (the link amount has nothing to match)', async () => {
    const built = buildAdapter();
    built.parser.initAnswer = { kind: 'OK', reqId: 'req_synthetic_1', amountNano: null };
    await expect(built.adapter.prepare(prepareContext())).rejects.toThrow('ADAPTER_DOWN');
    expect(built.latches).toEqual(['SHAPE']);
  });

  it.each([
    ['no deadline', null],
    ['NaN', Number.NaN],
    ['a fraction', NOW_SEC + 600.5],
    ['zero', 0],
    ['negative', -1],
    ['an unsafe integer', Number.MAX_SAFE_INTEGER + 2],
    ['past the longest link we know', NOW_SEC + LINK_MAX_VALIDITY_SEC + 1],
  ])('validUntilSec %s: SHAPE (SA L-2)', async (_, validUntilSec) => {
    const built = buildAdapter();
    built.parser.linkAnswer = {
      kind: 'OK',
      from: HOT_WALLET,
      confirmId: REQ_ID,
      validUntilSec,
      messages: [message],
    };
    await expect(built.adapter.prepare(prepareContext())).rejects.toThrow('ADAPTER_DOWN');
    expect(built.latches).toEqual(['SHAPE']);
  });

  it('a negative amount: SHAPE', async () => {
    const built = buildAdapter();
    built.parser.linkAnswer = {
      kind: 'OK',
      from: HOT_WALLET,
      confirmId: REQ_ID,
      validUntilSec: LINK_VALID_UNTIL,
      messages: [{ ...message, amountNano: -1n }],
    };
    await expect(built.adapter.prepare(prepareContext())).rejects.toThrow('ADAPTER_DOWN');
  });

  it('a Stars search answer with a notice on the payment path: only this order (stage 2 fix)', async () => {
    const built = buildAdapter();
    built.parser.searchAnswer = {
      kind: 'FOUND',
      recipient: 'synthetic-recipient-1',
      displayName: 'N',
      notices: ['PREMIUM_EXTENDS'],
    };
    await expect(built.adapter.prepare(prepareContext())).resolves.toMatchObject({
      status: 'REFUSED',
    });
    expect(built.api.methods()).toEqual(['searchStarsRecipient']);
    expect(built.latches).toEqual([]);
  });
});

describe('prepare: the link deadline boundaries', () => {
  it('exactly the minimum validity is paid; one second less throws LINK_EXPIRED (transient)', async () => {
    const built = buildAdapter();
    const exact = (NOW_MS + LINK_MIN_VALIDITY_MS) / 1_000;
    built.parser.linkAnswer = {
      kind: 'OK',
      from: HOT_WALLET,
      confirmId: REQ_ID,
      validUntilSec: exact,
      messages: [message],
    };
    await expect(built.adapter.prepare(prepareContext())).resolves.toMatchObject({
      status: 'READY',
    });
    built.parser.linkAnswer = {
      kind: 'OK',
      from: HOT_WALLET,
      confirmId: REQ_ID,
      validUntilSec: exact - 1,
      messages: [message],
    };
    const error: unknown = await built.adapter.prepare(prepareContext()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AdapterTransientError);
    expect(error).toMatchObject({ code: 'LINK_EXPIRED' });
    expect(built.latches).toEqual([]);
  });

  it('the longest link we know is still accepted', async () => {
    const built = buildAdapter();
    built.parser.linkAnswer = {
      kind: 'OK',
      from: HOT_WALLET,
      confirmId: REQ_ID,
      validUntilSec: NOW_SEC + LINK_MAX_VALIDITY_SEC,
      messages: [message],
    };
    await expect(built.adapter.prepare(prepareContext())).resolves.toMatchObject({
      status: 'READY',
    });
  });
});

describe('prepare: stale hash and deadlines (CR #11)', () => {
  it('a stale hash once: asked again with a fresh hash, then READY', async () => {
    const built = buildAdapter();
    built.parser.queue.push({ kind: 'FAILED', failure: 'STALE_HASH' });
    await expect(built.adapter.prepare(prepareContext())).resolves.toMatchObject({
      status: 'READY',
    });
    expect(built.api.refreshes).toBe(1);
  });

  it('a stale hash twice: transient (BUSY), nothing latched', async () => {
    const built = buildAdapter();
    built.parser.queue.push(
      { kind: 'FAILED', failure: 'STALE_HASH' },
      { kind: 'FAILED', failure: 'STALE_HASH' },
    );
    await expect(built.adapter.prepare(prepareContext())).rejects.toBeInstanceOf(
      FragmentUnavailableError,
    );
    expect(built.latches).toEqual([]);
  });

  it('the whole prepare runs under FRAGMENT_PREPARE_TIMEOUT_MS; a timed-out call is no result', async () => {
    const built = buildAdapter();
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    await expect(built.adapter.prepare(prepareContext())).rejects.toThrow('aborted');
    expect(timeout).toHaveBeenCalledWith(FRAGMENT_PREPARE_TIMEOUT_MS);
    expect(built.latches).toEqual([]);
  });

  it('a deadline that fires between two steps stops the second one (no latch, no result)', async () => {
    const built = buildAdapter();
    const controller = new AbortController();
    jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const search = built.parser.search.bind(built.parser);
    built.parser.search = (kind) => {
      controller.abort();
      return search(kind);
    };
    await expect(built.adapter.prepare(prepareContext())).rejects.toThrow('aborted');
    expect(built.api.methods()).toEqual(['searchStarsRecipient', 'initBuyStarsRequest']);
    expect(built.latches).toEqual([]);
    await expect(built.adapter.health()).resolves.toBe('OK');
  });

  it('validateRecipient runs under ADAPTER_CALL_TIMEOUT_MS: timed out is UNAVAILABLE', async () => {
    const built = buildAdapter();
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    await expect(
      built.adapter.validateRecipient(STARS, { username: 'synthetic_user' }, NO_SIGNAL),
    ).resolves.toEqual({ status: 'UNAVAILABLE' });
    expect(timeout).toHaveBeenCalledWith(ADAPTER_CALL_TIMEOUT_MS);
    expect(built.latches).toEqual([]);
  });
});
