import { beginCell, type Cell } from '@ton/core';
import {
  COMMENT_MAX_BYTES,
  commentText,
  fragmentComment,
  readFragmentComment,
} from '../ton-comment';
import {
  PayloadRefMismatchError,
  assertFragmentPayload,
  orderedKind,
} from '../ton-order-sign-checks';

// The payment comment (owner 2026-12-08, replacing the Ref = req_id rule of D-82 (4)(a)): the two
// recorded forms (2026-12-07, summary.linkPayloads), the product and count they name, and the Ref
// read by its shape only. The Refs here are synthetic.

const REQ = 'Synth0ReqId0Of24Chars0Ab';
const comment = (text: string, op = 0): Cell =>
  beginCell().storeUint(op, 32).storeStringTail(text).endCell();

describe('commentText', () => {
  it('reads an op-0 comment, also one that snakes over several cells', () => {
    expect(commentText(comment(`50 stars Ref#${REQ}`))).toBe(`50 stars Ref#${REQ}`);
    const long = `${'x'.repeat(300)} Ref#${REQ}`;
    expect(commentText(comment(long))).toBe(long);
  });

  it('null for another op, a split byte, a fork, too long or bad UTF-8', () => {
    expect(commentText(comment(`Ref#${REQ}`, 0x0f8a7ea5))).toBeNull();
    expect(commentText(beginCell().storeUint(0, 16).endCell())).toBeNull();
    expect(commentText(beginCell().storeUint(0, 32).storeUint(1, 3).endCell())).toBeNull();
    const fork = beginCell()
      .storeUint(0, 32)
      .storeRef(beginCell().storeStringTail('a').endCell())
      .storeRef(beginCell().storeStringTail('b').endCell())
      .endCell();
    expect(commentText(fork)).toBeNull();
    expect(commentText(comment('y'.repeat(COMMENT_MAX_BYTES + 1)))).toBeNull();
    const badUtf8 = beginCell()
      .storeUint(0, 32)
      .storeBuffer(Buffer.from([0xc3, 0x28]))
      .endCell();
    expect(commentText(badUtf8)).toBeNull();
  });
});

const STARS = (n: number | string, ref = REQ) => `${String(n)} Telegram Stars \n\nRef#${ref}`;
const PREMIUM = (n: number | string, ref = REQ) =>
  `Telegram Premium for ${String(n)} months \n\nRef#${ref}`;
const NBSP = ' ';
const NNBSP = ' ';
const ZWSP = '​';
const RLM = '‏';

describe('readFragmentComment: the recorded forms', () => {
  it.each([
    [STARS(50), { product: 'STARS', units: 50, ref: REQ }],
    [STARS(50, 'Ab12'), { product: 'STARS', units: 50, ref: 'Ab12' }],
    [STARS('1,000'), { product: 'STARS', units: 1_000, ref: REQ }],
    [STARS('10 000'), { product: 'STARS', units: 10_000, ref: REQ }],
    [STARS(1_000_000), { product: 'STARS', units: 1_000_000, ref: REQ }],
    [PREMIUM(3), { product: 'PREMIUM', units: 3, ref: REQ }],
    [PREMIUM(6, 'x_y-Z123'), { product: 'PREMIUM', units: 6, ref: 'x_y-Z123' }],
    // Record 3 (2026-12-09): Fragment words 12 months as "1 year".
    [
      `Telegram Premium for 1 year \n\nRef#AbCdEfGh9`,
      { product: 'PREMIUM', units: 12, ref: 'AbCdEfGh9' },
    ],
    [`50 Telegram Stars Ref#${REQ}`, { product: 'STARS', units: 50, ref: REQ }],
  ])('%j', (text, read) => {
    expect(readFragmentComment(text)).toEqual(read);
  });
});

// CR #1 / SA M-1: the outer form is known, the count is the ORDER's wording we never recorded. Only
// that order is held (units: null -> REFUSED UNITS), the adapter never latches on it.
describe('readFragmentComment: a known outer form with a count we cannot read (units null)', () => {
  it.each([
    ['1 000 with a no-break space', STARS(`1${NBSP}000`)],
    ['1 000 with a narrow no-break space', STARS(`1${NNBSP}000`)],
    ['1.000', STARS('1.000')],
    ['a zero count', STARS(0)],
    ['a leading zero', STARS('050')],
    ['a mixed grouping', STARS('1,000 000')],
    ['a broken group', STARS('1,00')],
    ['Unicode (Arabic-Indic) digits', STARS('٥٠')],
    ['a zero-width space in the count', STARS(`5${ZWSP}0`)],
    ['a right-to-left mark in the count', STARS(`${RLM}50`)],
  ])('Stars, %s: units null', (_, text) => {
    expect(readFragmentComment(text)).toEqual({
      product: 'STARS',
      units: null,
      ref: REQ,
    });
  });

  it.each([
    ['12 months (never recorded: Fragment writes "1 year")', PREMIUM(12)],
    ['a term Fragment does not sell', PREMIUM(24)],
    ['for 2 years', `Telegram Premium for 2 years \n\nRef#${REQ}`],
    ['for 1 years', `Telegram Premium for 1 years \n\nRef#${REQ}`],
    ['for 1 (no unit)', `Telegram Premium for 1 \n\nRef#${REQ}`],
    ['for 1 year twice', `Telegram Premium for 1 year 1 year \n\nRef#${REQ}`],
    ['one month, singular', `Telegram Premium for 1 month \n\nRef#${REQ}`],
    ['a leading zero', PREMIUM('03')],
    ['Unicode digits', PREMIUM('٣')],
  ])('Premium, %s: units null', (_, text) => {
    expect(readFragmentComment(text)).toEqual({
      product: 'PREMIUM',
      units: null,
      ref: REQ,
    });
  });
});

describe('readFragmentComment: an unknown comment (null, the adapter latches)', () => {
  it.each([
    ['no Ref', '50 Telegram Stars'],
    ['an empty Ref', '50 Telegram Stars \n\nRef#'],
    ['a Ref shorter than 4', STARS(50, 'abc')],
    ['a Ref longer than 64', STARS(50, 'a'.repeat(65))],
    ['a Ref with unsafe characters', STARS(50, 'ab.cd')],
    ['a zero-width space in the Ref', STARS(50, `Frag${ZWSP}Ref1`)],
    ['a right-to-left mark in the Ref', STARS(50, `${RLM}FragRef1`)],
    ['text after the Ref', `${STARS(50)} x`],
    ['a trailing line break', `${STARS(50)}\n`],
    ['two Refs', `${STARS(50)} Ref#${REQ}`],
    ['a second Ref hidden in the count', STARS(`Ref#${REQ}`)],
    ['a lower-case mark', `50 Telegram Stars \n\nref#${REQ}`],
    ['another wording', `50 stars \n\nRef#${REQ}`],
    ['a count on two lines', STARS('5\n0')],
    ['a count longer than 32', STARS('9'.repeat(33))],
  ])('%s: null', (_, text) => {
    expect(readFragmentComment(text)).toBeNull();
  });

  it('fragmentComment reads an op-0 payload only', () => {
    expect(fragmentComment(comment(PREMIUM(6)))).toEqual({
      product: 'PREMIUM',
      units: 6,
      ref: REQ,
    });
    expect(fragmentComment(comment(PREMIUM(6), 1))).toBeNull();
  });
});

describe('assertFragmentPayload (the signing-time check)', () => {
  const payload = comment(STARS(50, 'FragRef01'));
  const hash = payload.hash().toString('hex');
  const b64 = (cell: Cell) => cell.toBoc().toString('base64');
  const fragment = {
    product: 'STARS',
    reqId: REQ,
    quantity: 50,
    ref: 'FragRef01',
    refKey: 'fragref01',
  };
  const ORDERED = { product: 'STARS', units: 50 } as const;
  const request = (boc: unknown, patch: Record<string, unknown> = {}) => ({
    fragment: { ...fragment, ...patch },
    ton: { payloadBoc: boc },
  });

  it('passes for the stored payload naming the attempt and order product, count and Ref', () => {
    expect(() => assertFragmentPayload(request(b64(payload)), hash, ORDERED)).not.toThrow();
    const premium = comment(PREMIUM(3, 'PremRef01'));
    const premiumRequest = {
      fragment: {
        product: 'PREMIUM',
        reqId: REQ,
        months: 3,
        ref: 'PremRef01',
        refKey: 'premref01',
      },
      ton: { payloadBoc: b64(premium) },
    };
    expect(() =>
      assertFragmentPayload(premiumRequest, premium.hash().toString('hex'), {
        product: 'PREMIUM',
        units: 3,
      }),
    ).not.toThrow();
  });

  const other = (text: string) => {
    const cell = comment(text);
    return () => assertFragmentPayload(request(b64(cell)), cell.hash().toString('hex'), ORDERED);
  };
  const withPatch = (patch: Record<string, unknown>) => () =>
    assertFragmentPayload(request(b64(payload), patch), hash, ORDERED);

  it.each([
    [
      'a payload changed after prepare (hash)',
      () => assertFragmentPayload(request(b64(payload)), '0'.repeat(64), ORDERED),
    ],
    ['another count', other(STARS(51, 'FragRef01'))],
    ['a count we cannot read', other(STARS('1.000', 'FragRef01'))],
    ['another Ref', other(STARS(50, 'FragRef02'))],
    ['another product', other(PREMIUM(3, 'FragRef01'))],
    ['a comment of no recorded form', other('Ref#FragRef01')],
    ['no Ref on the attempt', withPatch({ ref: undefined })],
    ['no Ref key on the attempt', withPatch({ refKey: undefined })],
    ['a Ref key that is not the Ref', withPatch({ refKey: 'other01' })],
    ['a count of another type', withPatch({ quantity: '50' })],
    [
      'SA L-4: the order row names another count',
      () =>
        assertFragmentPayload(request(b64(payload)), hash, {
          product: 'STARS',
          units: 51,
        }),
    ],
    [
      'SA L-4: the order row is another product',
      () =>
        assertFragmentPayload(request(b64(payload)), hash, {
          product: 'PREMIUM',
          units: 50,
        }),
    ],
    [
      'SA L-4: the order row is no Fragment product',
      () =>
        assertFragmentPayload(request(b64(payload)), hash, {
          product: null,
          units: 50,
        }),
    ],
    ['SA L-4: no order row', () => assertFragmentPayload(request(b64(payload)), hash, null)],
    ['no payload', () => assertFragmentPayload({ fragment }, hash, ORDERED)],
    ['a payload that is no BOC', () => assertFragmentPayload(request('bm9wZQ=='), hash, ORDERED)],
    ['a request that is no object', () => assertFragmentPayload(null, hash, ORDERED)],
  ])('%s: PayloadRefMismatchError (nothing signed)', (_, run) => {
    expect(run).toThrow(PayloadRefMismatchError);
  });
});

describe('orderedKind (SA L-4: the order row product at signing)', () => {
  it('the Fragment slugs on any network', () => {
    expect(orderedKind('telegram-stars', 'mainnet')).toBe('STARS');
    expect(orderedKind('telegram-premium', 'mainnet')).toBe('PREMIUM');
  });

  it('another slug: never signed on mainnet, Stars off mainnet (the dry-run simulator rule)', () => {
    expect(orderedKind('ful-prod-1', 'mainnet')).toBeNull();
    expect(orderedKind('ful-prod-1', 'testnet')).toBe('STARS');
  });
});
