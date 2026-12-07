import { Address, beginCell } from '@ton/core';
import { DENIAL_STREAK_LIMIT } from '../fragment-latch';
import { liveHotWalletRaw } from '../fragment-live';
import { FRAGMENT_LINK_LIFETIME_SEC, linkLifetimeFits } from '../fragment-payout-link';
import { FragmentAdapter } from '../fragment.adapter';
import { linkMinValiditySec } from '../../../ton/ton-tokens';
import {
  HOT_WALLET,
  LINK_VALID_UNTIL,
  PAYEE,
  PAYLOAD_BOC,
  REQ_ID,
  buildAdapter,
  commentBoc,
  premiumContext,
  prepareContext,
  type Built,
} from './fragment-adapter.fakes';

// Stage 2 owner decisions (2026-11-30 22:55) and the D-82 (4)(a) Ref binding, on the adapter's
// decisions (the parse layer is scripted; fragment-parser.spec.ts covers Fragment's JSON).

const DENIED = { kind: 'FAILED', failure: 'DENIED' } as const;
/** Order n of customer `user` (by default its own customer: n). */
const order = (n: number, user = n) =>
  prepareContext({
    orderId: `cmorder00000000000000000${String(n)}`,
    userId: `cmuser000000000000000000${String(user)}`,
  });

function setLink(
  built: Built,
  patch: Partial<Record<'from' | 'confirmId', string | null>>,
  boc = PAYLOAD_BOC,
) {
  built.parser.linkAnswer = {
    kind: 'OK',
    validUntilSec: LINK_VALID_UNTIL,
    messages: [{ address: PAYEE, amountNano: 250_000_000n, payloadBoc: boc }],
    from: HOT_WALLET,
    confirmId: REQ_ID,
    ...patch,
  };
}

async function expectLatchedShape(built: Built): Promise<void> {
  await expect(built.adapter.prepare(prepareContext())).rejects.toThrow('ADAPTER_DOWN');
  expect(built.latches).toEqual(['SHAPE']);
  await expect(built.adapter.health()).resolves.toBe('DOWN');
}

describe('decision 4: the link is made out for our hot wallet', () => {
  it('raw or user-friendly spelling of our wallet: READY', async () => {
    const built = buildAdapter();
    const friendly = Address.parse(HOT_WALLET).toString({ bounceable: false });
    setLink(built, { from: friendly });
    await expect(built.adapter.prepare(prepareContext())).resolves.toMatchObject({
      status: 'READY',
    });
  });

  it('another wallet: REFUSED WALLET (held + held alert), nothing paid, no latch', async () => {
    const built = buildAdapter();
    setLink(built, { from: `0:${'cd'.repeat(32)}` });
    await expect(built.adapter.prepare(prepareContext())).resolves.toEqual({
      status: 'REFUSED',
      reason: 'the link is made out for another wallet than our hot wallet',
      code: 'WALLET',
    });
    expect(built.latches).toEqual([]);
  });

  it.each([
    ['no from', null],
    ['a from that is no address', 'not-an-address'],
  ])('%s: SHAPE (latched)', async (_, from) => {
    const built = buildAdapter();
    setLink(built, { from });
    await expectLatchedShape(built);
  });
});

describe('D-82 (4)(a): the payload names the request we initiated', () => {
  it.each([
    ['another request id', commentBoc('Ref#req_other_2')],
    ['no Ref at all', commentBoc('a comment without a reference')],
    ['two Refs', commentBoc(`Ref#${REQ_ID} Ref#${REQ_ID}`)],
    ['a prefix of ours', commentBoc(`Ref#${REQ_ID.slice(0, -1)}`)],
    ['not a text comment (op 1)', ''],
  ])('%s: SHAPE before anything is signed (latched)', async (_, boc) => {
    const built = buildAdapter();
    setLink(built, {}, boc === '' ? commentBocWithOp(1) : boc);
    await expectLatchedShape(built);
  });

  it('a confirm id other than the init req_id: SHAPE (latched)', async () => {
    const built = buildAdapter();
    setLink(built, { confirmId: 'req_other_2' });
    await expectLatchedShape(built);
  });

  it('the READY request carries the bound req_id and the payload hash', async () => {
    const built = buildAdapter();
    const result = await built.adapter.prepare(prepareContext());
    if (result.status !== 'READY') throw new Error(result.status);
    expect(result.prepared.request).toMatchObject({ fragment: { reqId: REQ_ID } });
  });
});

describe('decision 2 + SA M-3: an unknown {"error"} holds that order; 3 CUSTOMERS in a row latch', () => {
  it('one denial: REFUSED without a code (PROVIDER_REFUSED_UNSPECIFIED), adapter stays UP', async () => {
    const built = buildAdapter();
    built.parser.initAnswer = DENIED;
    await expect(built.adapter.prepare(order(1))).resolves.toEqual({
      status: 'REFUSED',
      reason: 'fragment answered an error we do not know',
    });
    expect(built.latches).toEqual([]);
    await expect(built.adapter.health()).resolves.toBe('OK');
  });

  it(`${String(DENIAL_STREAK_LIMIT)} different customers denied in a row close the latch`, async () => {
    const built = buildAdapter();
    built.parser.linkAnswer = DENIED;
    for (let n = 1; n < DENIAL_STREAK_LIMIT; n += 1) {
      await expect(built.adapter.prepare(order(n))).resolves.toMatchObject({ status: 'REFUSED' });
    }
    expect(built.latches).toEqual([]);
    await expect(built.adapter.prepare(order(DENIAL_STREAK_LIMIT))).resolves.toMatchObject({
      status: 'REFUSED',
    });
    expect(built.latches).toEqual(['SHAPE']);
    const calls = built.api.calls.length;
    await expect(built.adapter.prepare(order(9))).rejects.toThrow('ADAPTER_DOWN');
    expect(built.api.calls).toHaveLength(calls);
  });

  it('the same order denied again counts once', async () => {
    const built = buildAdapter();
    built.parser.initAnswer = DENIED;
    for (let i = 0; i < DENIAL_STREAK_LIMIT + 2; i += 1) await built.adapter.prepare(order(1));
    expect(built.latches).toEqual([]);
  });

  it('SA M-3: many orders of ONE customer, each held, never close the latch', async () => {
    const built = buildAdapter();
    built.parser.linkAnswer = DENIED;
    for (let n = 1; n <= DENIAL_STREAK_LIMIT * 2; n += 1) {
      await expect(built.adapter.prepare(order(n, 7))).resolves.toEqual({
        status: 'REFUSED',
        reason: 'fragment answered an error we do not know',
      });
    }
    expect(built.latches).toEqual([]);
    await expect(built.adapter.health()).resolves.toBe('OK');
  });

  it('SA M-3: two customers with many orders stay open; a third customer closes it', async () => {
    const built = buildAdapter();
    built.parser.initAnswer = DENIED;
    for (let n = 1; n <= 4; n += 1) await built.adapter.prepare(order(n, n % 2));
    expect(built.latches).toEqual([]);
    await built.adapter.prepare(order(5, 2));
    expect(built.latches).toEqual(['SHAPE']);
  });

  it('a READY prepare in between starts the streak again', async () => {
    const built = buildAdapter();
    // The queue answers search first, then init: the init of the order is denied.
    const deniedInit = () => built.parser.queue.push(built.parser.searchAnswer, DENIED);
    deniedInit();
    await built.adapter.prepare(order(1));
    deniedInit();
    await built.adapter.prepare(order(2));
    await expect(built.adapter.prepare(order(3))).resolves.toMatchObject({ status: 'READY' });
    deniedInit();
    await built.adapter.prepare(order(4));
    expect(built.latches).toEqual([]);
  });

  it('on a recipient check a denial is UNAVAILABLE and never counted toward the latch', async () => {
    const built = buildAdapter();
    built.parser.searchAnswer = DENIED;
    for (let i = 0; i < 20; i += 1) {
      await expect(
        built.adapter.validateRecipient(
          prepareContext().product,
          { username: 'synthetic_user' },
          new AbortController().signal,
        ),
      ).resolves.toEqual({ status: 'UNAVAILABLE' });
    }
    expect(built.latches).toEqual([]);
  });
});

describe('Premium stays UNAVAILABLE while its answers are unverified (owner)', () => {
  it('no check, prepare REFUSED PRODUCT, nothing asked', async () => {
    const built = buildAdapter();
    built.parser.verifiedKinds.delete('PREMIUM');
    await expect(
      built.adapter.validateRecipient(
        premiumContext(3).product,
        { username: 'synthetic_user' },
        new AbortController().signal,
      ),
    ).resolves.toEqual({ status: 'UNAVAILABLE' });
    await expect(built.adapter.prepare(premiumContext(3))).resolves.toMatchObject({
      status: 'REFUSED',
      code: 'PRODUCT',
    });
    expect(built.api.calls).toHaveLength(0);
  });
});

describe('SA I-3: the link lifetime against our minimum validity', () => {
  it('TON_SEND_VALID_SEC 30 fits the ~120 s link, 60 (the default) does not', () => {
    expect(FRAGMENT_LINK_LIFETIME_SEC).toBe(120);
    expect(linkLifetimeFits(linkMinValiditySec(30))).toBe(true);
    expect(linkLifetimeFits(linkMinValiditySec(45))).toBe(true);
    expect(linkLifetimeFits(linkMinValiditySec(46))).toBe(false);
    expect(linkLifetimeFits(linkMinValiditySec(60))).toBe(false);
  });

  it('liveHotWalletRaw: the raw wallet, or null (DOWN) when the link would not fit or no wallet', () => {
    const errors: string[] = [];
    const logger = { error: (m: string) => errors.push(m) };
    const friendly = Address.parse(HOT_WALLET).toString();
    expect(liveHotWalletRaw({ TON_WALLET_ADDRESS: friendly, TON_SEND_VALID_SEC: 30 }, logger)).toBe(
      HOT_WALLET,
    );
    expect(
      liveHotWalletRaw({ TON_WALLET_ADDRESS: friendly, TON_SEND_VALID_SEC: 60 }, logger),
    ).toBeNull();
    expect(
      liveHotWalletRaw({ TON_WALLET_ADDRESS: undefined, TON_SEND_VALID_SEC: 30 }, logger),
    ).toBeNull();
    expect(
      liveHotWalletRaw({ TON_WALLET_ADDRESS: 'nope', TON_SEND_VALID_SEC: 30 }, logger),
    ).toBeNull();
    expect(errors).toHaveLength(3);
    // Never the address itself in a log line.
    expect(errors.join('\n')).not.toContain(HOT_WALLET.slice(2, 20));
  });

  it('no hot wallet: the adapter is DOWN and asks nothing', async () => {
    const built = buildAdapter();
    const down = new FragmentAdapter({
      client: built.api,
      parser: built.parser,
      sessionHealth: () => Promise.resolve('OK'),
      payAddresses: new Set([PAYEE]),
      linkMinValidityMs: 0,
      hotWalletRaw: null,
    });
    await expect(down.health()).resolves.toBe('DOWN');
    await expect(down.prepare(prepareContext())).rejects.toThrow('ADAPTER_DOWN');
    expect(built.api.calls).toHaveLength(0);
  });
});

/** A non-comment body (op ≠ 0) that still carries our Ref in its bytes. */
function commentBocWithOp(op: number): string {
  return beginCell()
    .storeUint(op, 32)
    .storeStringTail(`Ref#${REQ_ID}`)
    .endCell()
    .toBoc()
    .toString('base64');
}
