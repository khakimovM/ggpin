import type { Tx } from '@repo/db';
import { FRAGMENT_PRODUCT_SLUGS, type FragmentProductKind } from '@repo/shared';
import { Cell } from '@ton/core';
import { FRAGMENT_RECORDED_PAYEES_RAW } from '../../adapters/fragment/fragment-payees';
import { commentBoc, starsComment } from '../../adapters/fragment/__tests__/fragment-adapter.fakes';
import { premiumComment } from '../../adapters/fragment/__fixtures__/fragment-premium-recorded';
import { hold } from '../ton-sign-guards';
import { orderSignRefusal, payeeOfAnotherOrdered } from '../ton-order-sign-checks';
import type { StoreOrder, StoreRequest } from '../ton-transfer.repository';

// D-89 SA L-3 at signing time: FRAGMENT_PAY_ADDRESSES lists both products' payees, so the signing
// transaction itself refuses a payout of one product to the other product's recorded payee (HELD
// PAY_ADDRESS_NOT_ALLOWED, nothing signed). The database steps are faked: only the decision counts.

jest.mock('../ton-sign-guards', () => {
  const actual: Record<string, unknown> = jest.requireActual('../ton-sign-guards');
  return { ...actual, hold: jest.fn(() => Promise.resolve()) };
});
jest.mock('../ton-duplicate-payload', () => {
  const actual: Record<string, unknown> = jest.requireActual('../ton-duplicate-payload');
  return { ...actual, duplicatePayload: jest.fn(() => Promise.resolve(false)) };
});

const STARS_RAW = FRAGMENT_RECORDED_PAYEES_RAW.STARS;
const PREMIUM_RAW = FRAGMENT_RECORDED_PAYEES_RAW.PREMIUM;
const OTHER_RAW = `0:${'b'.repeat(64)}`;
const REQ = 'Synth0ReqId0Of24Chars0Ab';

/** The attempt's stored request of a Fragment payout of `kind` (the comment form as recorded). */
function attemptOf(kind: FragmentProductKind) {
  const units = kind === 'STARS' ? 50 : 3;
  const boc = commentBoc(
    kind === 'STARS' ? starsComment(50, 'FragRef01') : premiumComment(3, 'FragRef01'),
  );
  const count = kind === 'STARS' ? { quantity: units } : { months: units };
  const request = {
    fragment: { product: kind, reqId: REQ, ...count, ref: 'FragRef01', refKey: 'fragref01' },
    ton: { payloadBoc: boc },
  };
  return { request, units, hash: Cell.fromBase64(boc).hash().toString('hex') };
}

/** A fake signing transaction holding the attempt and its order row. */
function txOf(kind: FragmentProductKind): Tx {
  const attempt = attemptOf(kind);
  const tx = {
    fulfillmentAttempt: {
      findUnique: jest.fn(() => Promise.resolve({ request: attempt.request })),
    },
    order: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          quantity: attempt.units,
          product: { slug: FRAGMENT_PRODUCT_SLUGS[kind] },
        }),
      ),
    },
  };
  return tx as unknown as Tx;
}

function requestOf(kind: FragmentProductKind, toAddress: string): StoreRequest {
  const order: StoreOrder = {
    orderId: 'order',
    attemptId: 'attempt',
    allowedTo: new Set([STARS_RAW, PREMIUM_RAW, OTHER_RAW]),
    linkValidUntilSec: null,
    payloadHash: attemptOf(kind).hash,
  };
  return {
    order,
    network: 'mainnet',
    walletAddress: `0:${'c'.repeat(64)}`,
    toAddress,
    amountNano: 1n,
    seqno: 1,
    validUntilSec: 2_000_000_000,
    limits: { perOrderMaxNano: 10n, dailyMaxNano: 10n },
    chainTimeSec: 2_000_000_000,
    maxSignLagSec: 5,
    sign: () => {
      throw new Error('never signed here');
    },
  };
}

const holdMock = jest.mocked(hold);

beforeEach(() => holdMock.mockClear());

describe('orderSignRefusal: the payee belongs to the order product (D-89 SA L-3)', () => {
  it.each([
    ['STARS', STARS_RAW],
    ['PREMIUM', PREMIUM_RAW],
  ] as const)('%s to its own recorded payee: signed (null)', async (kind, to) => {
    await expect(orderSignRefusal(txOf(kind), requestOf(kind, to), 0)).resolves.toBeNull();
    expect(holdMock).not.toHaveBeenCalled();
  });

  it.each([
    ['STARS', PREMIUM_RAW],
    ['PREMIUM', STARS_RAW],
  ] as const)('%s to the other product recorded payee: HELD, nothing signed', async (kind, to) => {
    await expect(orderSignRefusal(txOf(kind), requestOf(kind, to), 0)).resolves.toEqual({
      kind: 'HELD',
      reason: 'ADAPTER_ERROR',
    });
    expect(holdMock).toHaveBeenCalledWith(
      expect.anything(),
      'order',
      'attempt',
      'PAY_ADDRESS_NOT_ALLOWED',
    );
  });

  it('an allowed payee recorded for no product is judged by the allowlist alone', async () => {
    await expect(
      orderSignRefusal(txOf('STARS'), requestOf('STARS', OTHER_RAW), 0),
    ).resolves.toBeNull();
    expect(holdMock).not.toHaveBeenCalled();
  });
});

describe('orderSignRefusal: a payout without a Fragment reqId (review SA L-1)', () => {
  /** An attempt whose request carries no `fragment.reqId` (a non-Fragment or broken attempt). */
  function txWithoutReqId(): { tx: Tx; orderRead: jest.Mock } {
    const orderRead = jest.fn(() => Promise.resolve(null));
    const tx = {
      fulfillmentAttempt: {
        findUnique: jest.fn(() => Promise.resolve({ request: { ton: { payloadBoc: 'x' } } })),
      },
      order: { findUnique: orderRead },
    };
    return { tx: tx as unknown as Tx, orderRead };
  }

  it.each([
    ['the Stars', STARS_RAW],
    ['the Premium', PREMIUM_RAW],
  ])('to %s recorded payee: HELD PAY_ADDRESS_NOT_ALLOWED, nothing signed', async (_, to) => {
    const { tx } = txWithoutReqId();
    await expect(orderSignRefusal(tx, requestOf('STARS', to), 0)).resolves.toEqual({
      kind: 'HELD',
      reason: 'ADAPTER_ERROR',
    });
    expect(holdMock).toHaveBeenCalledWith(tx, 'order', 'attempt', 'PAY_ADDRESS_NOT_ALLOWED');
  });

  it('to an allowed address recorded for no product: unchanged (null), no Fragment checks', async () => {
    const { tx, orderRead } = txWithoutReqId();
    await expect(orderSignRefusal(tx, requestOf('STARS', OTHER_RAW), 0)).resolves.toBeNull();
    expect(holdMock).not.toHaveBeenCalled();
    expect(orderRead).not.toHaveBeenCalled();
  });
});

describe('payeeOfAnotherOrdered', () => {
  it('fail-closed without an order product: no recorded payee is paid', () => {
    expect(payeeOfAnotherOrdered(STARS_RAW, null)).toBe(true);
    expect(payeeOfAnotherOrdered(PREMIUM_RAW, { product: null, units: 1 })).toBe(true);
    expect(payeeOfAnotherOrdered(OTHER_RAW, null)).toBe(false);
  });

  it('the product own payee passes, the other one does not', () => {
    expect(payeeOfAnotherOrdered(STARS_RAW, { product: 'STARS', units: 50 })).toBe(false);
    expect(payeeOfAnotherOrdered(PREMIUM_RAW, { product: 'STARS', units: 50 })).toBe(true);
    expect(payeeOfAnotherOrdered(PREMIUM_RAW, { product: 'PREMIUM', units: 3 })).toBe(false);
    expect(payeeOfAnotherOrdered(STARS_RAW, { product: 'PREMIUM', units: 3 })).toBe(true);
  });
});
