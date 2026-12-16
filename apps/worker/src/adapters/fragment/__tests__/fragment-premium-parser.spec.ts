import { Cell, beginCell } from '@ton/core';
import type { RawAnswer } from '../fragment-answers';
import { RECORDED_FRAGMENT_PARSER as parser, tonDecimalToNano } from '../fragment-parser';
import { fragmentComment } from '../../../ton/ton-comment';
import { accessDenied, initBuyStars } from '../__fixtures__/fragment-stars-recorded';
import {
  RECORDED_PREMIUM_AMOUNT,
  RECORDED_PREMIUM_AMOUNT_NANO,
  RECORDED_PREMIUM_PAYEE,
  RECORDED_PREMIUM_REQ_ID,
  RECORDED_PREMIUM_VALID_UNTIL,
  RECORDED_PREMIUM_HALF_AMOUNT,
  RECORDED_PREMIUM_HALF_AMOUNT_NANO,
  RECORDED_PREMIUM_HALF_COMMENT,
  RECORDED_PREMIUM_YEAR_AMOUNT,
  RECORDED_PREMIUM_YEAR_AMOUNT_NANO,
  RECORDED_PREMIUM_YEAR_COMMENT,
  SYNTHETIC_HALF_REF,
  SYNTHETIC_PREMIUM_REF,
  SYNTHETIC_YEAR_REF,
  giftPremiumLink,
  initGiftPremium,
  premiumComment,
  searchPremiumFound,
  searchPremiumHolderFound,
  searchPremiumRefused,
} from '../__fixtures__/fragment-premium-recorded';
import { HOT_WALLET, commentBoc } from './fragment-adapter.fakes';

// The Premium parse layer against the owner's 2026-12-07 recording (keys and types as recorded,
// values synthetic) and the owner's decision 1: a key we have not seen is SHAPE.

const ok = (body: unknown): RawAnswer => ({ status: 200, body: JSON.stringify(body) });
const PAYLOAD = commentBoc(premiumComment(3, RECORDED_PREMIUM_REQ_ID));
const link = () => giftPremiumLink(HOT_WALLET, PAYLOAD);
const SHAPE = { kind: 'FAILED', failure: 'SHAPE' };
const DENIED = { kind: 'FAILED', failure: 'DENIED' };

describe('RECORDED_FRAGMENT_PARSER: the recorded Premium answers', () => {
  it('search: FOUND with the handle and the name, no notice', () => {
    expect(parser.search('PREMIUM', ok(searchPremiumFound))).toEqual({
      kind: 'FOUND',
      recipient: 'synthetic-premium-recipient',
      displayName: 'Synthetic Premium Name',
      notices: [],
    });
    const self = { ...searchPremiumFound, found: { ...searchPremiumFound.found, myself: true } };
    expect(parser.search('PREMIUM', ok(self))).toMatchObject({ kind: 'FOUND' });
  });

  it('the known refusal of a Premium holder is HAS_PREMIUM, on the Premium search only', () => {
    const { error } = searchPremiumRefused;
    for (const text of [error, `  ${error.toUpperCase()} `, error.slice(0, -1)]) {
      expect(parser.search('PREMIUM', ok({ error: text }))).toEqual({ kind: 'HAS_PREMIUM' });
    }
    expect(parser.search('STARS', ok(searchPremiumRefused))).toEqual(DENIED);
    expect(parser.init('PREMIUM', ok(searchPremiumRefused))).toEqual(DENIED);
    // Only the whole sentence, in exactly the known answer.
    expect(parser.search('PREMIUM', ok({ error: `${error} Try later.` }))).toEqual(DENIED);
    expect(parser.search('PREMIUM', ok({ error, extra: 1 }))).toEqual(SHAPE);
    expect(
      parser.search('PREMIUM', { status: 500, body: JSON.stringify(searchPremiumRefused) }),
    ).toEqual(SHAPE);
  });

  it('a holder Fragment does not refuse is a plain FOUND: no HAS_PREMIUM, no PREMIUM_EXTENDS', () => {
    // search-premium-holder.json: Fragment says nothing about a running subscription, so the
    // parser cannot tell and does not guess (docs/suppliers/fragment.md §6).
    expect(parser.search('PREMIUM', ok(searchPremiumHolderFound))).toEqual({
      kind: 'FOUND',
      recipient: 'synthetic-holder-recipient',
      displayName: 'Synthetic Holder Name',
      notices: [],
    });
  });

  it('init: the request id and the price "15.11" TON = 15 110 000 000 nanotons', () => {
    expect(parser.init('PREMIUM', ok(initGiftPremium))).toEqual({
      kind: 'OK',
      reqId: RECORDED_PREMIUM_REQ_ID,
      amountNano: 15_110_000_000n,
    });
    // The recorded init price and the recorded link amount are one value.
    expect(tonDecimalToNano(RECORDED_PREMIUM_AMOUNT)).toBe(BigInt(RECORDED_PREMIUM_AMOUNT_NANO));
  });

  it('link: one message to the Premium payee, the deadline, the sender and the confirm id', () => {
    expect(parser.link('PREMIUM', ok(link()))).toEqual({
      kind: 'OK',
      validUntilSec: RECORDED_PREMIUM_VALID_UNTIL,
      messages: [
        { address: RECORDED_PREMIUM_PAYEE, amountNano: 15_110_000_000n, payloadBoc: PAYLOAD },
      ],
      from: HOT_WALLET,
      confirmId: RECORDED_PREMIUM_REQ_ID,
    });
  });
});

describe('RECORDED_FRAGMENT_PARSER: Premium fail-closed (owner decisions 1 and 2)', () => {
  it.each([
    ['search', () => parser.search('PREMIUM', ok({ ...searchPremiumFound, extra: 1 }))],
    [
      'search.found (a "has Premium" key we never saw)',
      () =>
        parser.search(
          'PREMIUM',
          ok({ ok: true, found: { ...searchPremiumFound.found, premium: true } }),
        ),
    ],
    ['init', () => parser.init('PREMIUM', ok({ ...initGiftPremium, new_key: 'x' }))],
    [
      'init (the Stars to_bot)',
      () => parser.init('PREMIUM', ok({ ...initGiftPremium, to_bot: false })),
    ],
    ['link', () => parser.link('PREMIUM', ok({ ...link(), extra: true }))],
    [
      'link.transaction',
      () => parser.link('PREMIUM', ok({ ...link(), transaction: { ...link().transaction, x: 1 } })),
    ],
    [
      'confirm_params',
      () => parser.link('PREMIUM', ok({ ...link(), confirm_params: { id: 'x', y: 1 } })),
    ],
  ])('an unknown key in %s: SHAPE', (_, answer) => {
    expect(answer()).toEqual(SHAPE);
  });

  it('the Stars init is not a Premium init and the Premium init is not a Stars init', () => {
    expect(parser.init('PREMIUM', ok(initBuyStars))).toEqual(SHAPE);
    expect(parser.init('STARS', ok(initGiftPremium))).toEqual(SHAPE);
  });

  it.each(['', '0', '-15.11', '1e1', ' 15.11', '15.110000000001'])(
    'init amount %j: SHAPE (the price is required and positive)',
    (amount) => {
      expect(parser.init('PREMIUM', ok({ ...initGiftPremium, amount }))).toEqual(SHAPE);
    },
  );

  it('init amount as a JSON number is SHAPE (never a float)', () => {
    expect(parser.init('PREMIUM', ok({ ...initGiftPremium, amount: 15.11 }))).toEqual(SHAPE);
  });

  it.each([
    ['a status other than 200', { status: 302, body: JSON.stringify(initGiftPremium) }],
    ['a body that is not JSON', { status: 200, body: '<html>' }],
    ['ok: false', ok({ ...link(), ok: false })],
    ['another confirm method', ok({ ...link(), confirm_method: 'payReq' })],
    ['no message', ok({ ...link(), transaction: { ...link().transaction, messages: [] } })],
  ])('link: %s is SHAPE', (_, raw) => {
    expect(parser.link('PREMIUM', raw)).toEqual(SHAPE);
  });

  it('{"error": "Access denied"} is DENIED on every Premium method', () => {
    expect(parser.search('PREMIUM', ok(accessDenied))).toEqual(DENIED);
    expect(parser.init('PREMIUM', ok(accessDenied))).toEqual(DENIED);
    expect(parser.link('PREMIUM', ok(accessDenied))).toEqual(DENIED);
  });
});

describe('the recorded Premium comment (ton/ton-comment.ts reads it)', () => {
  const read = (text: string) => fragmentComment(Cell.fromBase64(commentBoc(text)));

  // All three terms are recorded: 3 months (2026-12-07), 6 months (record 4) and 12 months as
  // "1 year" (record 3), both on 2026-12-09.
  it.each([3, 6, 12] as const)(
    'a %i-month comment in the recorded wording + a Fragment Ref',
    (months) => {
      expect(read(premiumComment(months, SYNTHETIC_PREMIUM_REF))).toEqual({
        product: 'PREMIUM',
        units: months,
        ref: SYNTHETIC_PREMIUM_REF,
      });
    },
  );

  it.each([
    ['record 3: "for 1 year"', RECORDED_PREMIUM_YEAR_COMMENT, 12, SYNTHETIC_YEAR_REF],
    ['record 4: "for 6 months"', RECORDED_PREMIUM_HALF_COMMENT, 6, SYNTHETIC_HALF_REF],
  ])('%s reads as its months', (_, text, months, ref) => {
    expect(read(text)).toEqual({ product: 'PREMIUM', units: months, ref });
  });

  it.each([
    ['record 3 (12 months)', RECORDED_PREMIUM_YEAR_AMOUNT, RECORDED_PREMIUM_YEAR_AMOUNT_NANO],
    ['record 4 (6 months)', RECORDED_PREMIUM_HALF_AMOUNT, RECORDED_PREMIUM_HALF_AMOUNT_NANO],
  ])('%s: the init amount is the link amount', (_, amount, nano) => {
    expect(tonDecimalToNano(amount)).toBe(BigInt(nano));
  });

  it.each([
    ['no Ref', 'Telegram Premium for 3 months'],
    ['text after the Ref', `${premiumComment(3, SYNTHETIC_PREMIUM_REF)} extra`],
    ['two Refs', `${premiumComment(3, 'abcd')} Ref#efgh`],
    ['text before', `x ${premiumComment(3, SYNTHETIC_PREMIUM_REF)}`],
  ])('%s: null', (_, text) => {
    expect(read(text)).toBeNull();
  });

  it.each([
    ['one month, singular', 'Telegram Premium for 1 month \n\nRef#SynthPremRef'],
    ['for 12 months (never recorded)', 'Telegram Premium for 12 months \n\nRef#SynthPremRef'],
    ['for 2 years', 'Telegram Premium for 2 years \n\nRef#SynthPremRef'],
    ['for 1 years', 'Telegram Premium for 1 years \n\nRef#SynthPremRef'],
    ['for 1 (no unit)', 'Telegram Premium for 1 \n\nRef#SynthPremRef'],
    ['for 6 month, singular', 'Telegram Premium for 6 month \n\nRef#SynthPremRef'],
  ])('%s: the outer form is known, the months unreadable (units null)', (_, text) => {
    expect(read(text)).toEqual({ product: 'PREMIUM', units: null, ref: SYNTHETIC_PREMIUM_REF });
  });

  it('a body that is not an op-0 comment: null', () => {
    const op1 = beginCell()
      .storeUint(1, 32)
      .storeStringTail(premiumComment(3, SYNTHETIC_PREMIUM_REF))
      .endCell();
    expect(fragmentComment(op1)).toBeNull();
  });
});
