import type { RawAnswer } from '../fragment-answers';
import { RECORDED_FRAGMENT_PARSER as parser, tonDecimalToNano } from '../fragment-parser';
import {
  RECORDED_REQ_ID,
  accessDenied,
  buyStarsLink,
  initBuyStars,
  searchNobodyFound,
  searchStarsFound,
} from '../__fixtures__/fragment-stars-recorded';
import { HOT_WALLET, PAYEE, commentBoc } from './fragment-adapter.fakes';

// The Stars parse layer (stage 2) against the recorded answers (keys and types as recorded, values
// synthetic) and the owner's decision 1: a key we have not seen is SHAPE. Premium's recorded
// answers: fragment-premium-parser.spec.ts.

const ok = (body: unknown): RawAnswer => ({ status: 200, body: JSON.stringify(body) });
const PAYLOAD = commentBoc(`Ref#${RECORDED_REQ_ID}`);
const link = () => buyStarsLink(PAYEE, HOT_WALLET, PAYLOAD);
const SHAPE = { kind: 'FAILED', failure: 'SHAPE' };
const DENIED = { kind: 'FAILED', failure: 'DENIED' };

describe('RECORDED_FRAGMENT_PARSER: the recorded Stars answers', () => {
  it('is verified for Stars and, since the 2026-12-07 recording, for Premium', () => {
    expect(parser.verified).toBe(true);
    expect(parser.verifiedFor('STARS')).toBe(true);
    expect(parser.verifiedFor('PREMIUM')).toBe(true);
  });

  it('search: FOUND with the handle and the name (myself is never the recipient)', () => {
    expect(parser.search('STARS', ok(searchStarsFound))).toEqual({
      kind: 'FOUND',
      recipient: 'synthetic-recipient-handle',
      displayName: 'Synthetic Name',
      notices: [],
    });
    const other = { ...searchStarsFound, found: { ...searchStarsFound.found, myself: false } };
    expect(parser.search('STARS', ok(other))).toMatchObject({ kind: 'FOUND' });
    const noPhoto = { ...searchStarsFound, found: { ...searchStarsFound.found, photo: null } };
    expect(parser.search('STARS', ok(noPhoto))).toMatchObject({ kind: 'FOUND' });
  });

  it.each(['STARS', 'PREMIUM'] as const)('%s search: nobody found is NOT_FOUND', (kind) => {
    const { error } = searchNobodyFound;
    for (const text of [error, `  ${error.toUpperCase()} `, error.slice(0, -1)]) {
      expect(parser.search(kind, ok({ error: text }))).toEqual({ kind: 'NOT_FOUND' });
    }
    // Only the whole sentence, in exactly the known answer, and only on the search.
    expect(parser.search(kind, ok({ error: `${error} Try later.` }))).toEqual(DENIED);
    expect(parser.search(kind, ok({ error, extra: 1 }))).toEqual(SHAPE);
    expect(parser.search(kind, { status: 500, body: JSON.stringify(searchNobodyFound) })).toEqual(
      SHAPE,
    );
    expect(parser.init(kind, ok(searchNobodyFound))).toEqual(DENIED);
    expect(parser.link(kind, ok(searchNobodyFound))).toEqual(DENIED);
  });

  it('init: the request id and the price "0.77" TON = 770 000 000 nanotons', () => {
    expect(parser.init('STARS', ok(initBuyStars))).toEqual({
      kind: 'OK',
      reqId: RECORDED_REQ_ID,
      amountNano: 770_000_000n,
    });
  });

  it('link: one message, the deadline, the sender and the confirm id', () => {
    expect(parser.link('STARS', ok(link()))).toEqual({
      kind: 'OK',
      validUntilSec: 1_796_018_142,
      messages: [{ address: PAYEE, amountNano: 770_000_000n, payloadBoc: PAYLOAD }],
      from: HOT_WALLET,
      confirmId: RECORDED_REQ_ID,
    });
  });

  it('sameRecipient is exact equality', () => {
    expect(parser.sameRecipient('a', 'a')).toBe(true);
    expect(parser.sameRecipient('a', 'A')).toBe(false);
  });
});

describe('RECORDED_FRAGMENT_PARSER: fail-closed (owner decisions 1 and 2)', () => {
  it.each([
    ['search', () => parser.search('STARS', ok({ ...searchStarsFound, extra: 1 }))],
    [
      'search.found',
      () =>
        parser.search('STARS', ok({ ok: true, found: { ...searchStarsFound.found, premium: 1 } })),
    ],
    ['init', () => parser.init('STARS', ok({ ...initBuyStars, new_key: 'x' }))],
    ['link', () => parser.link('STARS', ok({ ...link(), extra: true }))],
    [
      'link.transaction',
      () => parser.link('STARS', ok({ ...link(), transaction: { ...link().transaction, x: 1 } })),
    ],
    [
      'a message with stateInit (SA 4)',
      () => {
        const body = link();
        const messages = [
          { address: PAYEE, amount: '770000000', payload: PAYLOAD, stateInit: 'te6' },
        ];
        return parser.link(
          'STARS',
          ok({ ...body, transaction: { ...body.transaction, messages } }),
        );
      },
    ],
    [
      'confirm_params',
      () => parser.link('STARS', ok({ ...link(), confirm_params: { id: 'x', y: 1 } })),
    ],
  ])('an unknown key in %s: SHAPE', (_, answer) => {
    expect(answer()).toEqual(SHAPE);
  });

  it.each([
    ['a status other than 200', { status: 302, body: JSON.stringify(initBuyStars) }],
    ['a body that is not JSON', { status: 200, body: '<html>' }],
    ['an empty body', { status: 200, body: '' }],
    ['ok: false', ok({ ...link(), ok: false })],
    [
      'validUntil as a string',
      ok({ ...link(), transaction: { ...link().transaction, validUntil: '1' } }),
    ],
    [
      'validUntil as a fraction',
      ok({ ...link(), transaction: { ...link().transaction, validUntil: 1.5 } }),
    ],
    ['no message', ok({ ...link(), transaction: { ...link().transaction, messages: [] } })],
    ['another confirm method', ok({ ...link(), confirm_method: 'payReq' })],
    ['no from', ok({ ...link(), transaction: { ...link().transaction, from: undefined } })],
    [
      'an amount that is not digits',
      ok({
        ...link(),
        transaction: {
          ...link().transaction,
          messages: [{ address: PAYEE, amount: '7.7e8', payload: PAYLOAD }],
        },
      }),
    ],
  ])('link: %s is SHAPE', (_, raw) => {
    expect(parser.link('STARS', raw)).toEqual(SHAPE);
  });

  it.each(['', '0', '0.0', '-1', '-0.77', '1e9', '0x10', ' 0.77', '0.77 ', '.77', '1.0000000001'])(
    'init amount %j: SHAPE (the price is required and positive)',
    (amount) => {
      expect(parser.init('STARS', ok({ ...initBuyStars, amount }))).toEqual(SHAPE);
    },
  );

  it('init amount as a JSON number is SHAPE (never a float)', () => {
    expect(parser.init('STARS', ok({ ...initBuyStars, amount: 0.77 }))).toEqual(SHAPE);
  });

  it('{"error": "Access denied"} is DENIED on every method, never KYC or NOT_FOUND', () => {
    expect(parser.search('STARS', ok(accessDenied))).toEqual(DENIED);
    expect(parser.init('STARS', ok(accessDenied))).toEqual(DENIED);
    expect(parser.link('STARS', ok(accessDenied))).toEqual(DENIED);
    // An error answer with another key is not the recorded form: SHAPE.
    expect(parser.init('STARS', ok({ error: 'Access denied', ok: false }))).toEqual(SHAPE);
    expect(parser.init('STARS', ok({ error: '' }))).toEqual(SHAPE);
  });

  it('the Stars init (with to_bot) is not a Premium init: SHAPE on Premium', () => {
    // Premium's own answers: fragment-premium-parser.spec.ts.
    expect(parser.init('PREMIUM', ok(initBuyStars))).toEqual(SHAPE);
  });
});

describe('tonDecimalToNano (shared money module)', () => {
  it.each([
    ['0.77', 770_000_000n],
    ['1', 1_000_000_000n],
    ['12.5', 12_500_000_000n],
    ['0.000000001', 1n],
    ['100', 100_000_000_000n],
  ])('%s TON = %s nanotons', (amount, nano) => {
    expect(tonDecimalToNano(amount)).toBe(nano);
  });

  it.each(['0', '0.000000000', '-1', '1.0000000001', 'abc'])('%j: null', (amount) => {
    expect(tonDecimalToNano(amount)).toBeNull();
  });
});

describe('stage 2 fix (SA M-1): display-only fields', () => {
  it('an account without a picture (no photo key at all) is FOUND', () => {
    const { photo: _photo, ...found } = searchStarsFound.found;
    expect(parser.search('STARS', ok({ ok: true, found }))).toMatchObject({ kind: 'FOUND' });
  });
});
