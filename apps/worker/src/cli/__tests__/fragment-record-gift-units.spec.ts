import path from 'node:path';
import { FAKE } from '../../adapters/fragment/__tests__/fragment-fakes';
import { GIFT, giftSecretForms } from '../../adapters/fragment/__tests__/gift-fakes';
import { FRAGMENT_RECORD_USAGE, parseFragmentRecordArgs } from '../fragment-record-args';
import type { FakeCall } from './fake-fragment';
import { CONFIRM, expectClean, runRecorder, useTempFolder } from './record-harness';

// --gift-stars / --gift-months (owner 2026-12-08): the gift steps may ask for 1000+ Stars and for
// 6 or 12 months of Premium, so the comment of those links can be recorded (money-free like every
// step). Only with --gift-recipient; the owner's own steps keep 50 Stars and 3 months.

const CTX = { home: path.resolve('/home/x'), cwd: path.resolve('/home/x'), now: new Date(0) };
const BASE = ['--cookies', 'c.txt', '--username', 'owner_one', '--telegram-id', '700100200'];
const GIFT_ARGS = ['--gift-recipient', GIFT.username, '--gift-recipient-name', GIFT.name];
const parse = (extra: string[]) => () => parseFragmentRecordArgs([...BASE, ...extra], CTX);

describe('--gift-stars / --gift-months arguments', () => {
  it('a gift run asks for 50 Stars and 3 months unless told otherwise', () => {
    const args = parse([...CONFIRM, ...GIFT_ARGS])();
    expect(args.giftStars).toBe(50);
    expect(args.giftMonths).toBe(3);
    const big = parse([...CONFIRM, ...GIFT_ARGS, '--gift-stars', '1000', '--gift-months', '12'])();
    expect(big.giftStars).toBe(1_000);
    expect(big.giftMonths).toBe(12);
    expect(parse([...CONFIRM, ...GIFT_ARGS, '--gift-stars', '1000000'])().giftStars).toBe(
      1_000_000,
    );
    expect(parse([...CONFIRM, ...GIFT_ARGS, '--gift-months', '6'])().giftMonths).toBe(6);
  });

  it('without --gift-recipient: no gift quantity at all, and the options are refused', () => {
    const args = parse(CONFIRM)();
    expect(args).not.toHaveProperty('giftStars');
    expect(args).not.toHaveProperty('giftMonths');
    expect(parse([...CONFIRM, '--gift-stars', '1000'])).toThrow(
      '--gift-stars and --gift-months need --gift-recipient',
    );
    expect(parse([...CONFIRM, '--gift-months', '12'])).toThrow(
      '--gift-stars and --gift-months need --gift-recipient',
    );
  });

  it.each(['49', '0', '1000001', '1e3', '12.5', '+100', ' 100', 'abc', '', '0100000000'])(
    '--gift-stars %j: refused',
    (value) => {
      expect(parse([...CONFIRM, ...GIFT_ARGS, '--gift-stars', value])).toThrow(
        '--gift-stars must be a whole number from 50 to 1000000',
      );
    },
  );

  it.each(['1', '24', '03', 'six', '', '12 '])('--gift-months %j: refused', (value) => {
    expect(parse([...CONFIRM, ...GIFT_ARGS, '--gift-months', value])).toThrow(
      '--gift-months must be 3, 6 or 12',
    );
  });

  it('the usage names both options', () => {
    expect(FRAGMENT_RECORD_USAGE).toContain('[--gift-stars <50..1000000>]');
    expect(FRAGMENT_RECORD_USAGE).toContain('[--gift-months <3|6|12>]');
  });
});

describe('--gift-stars / --gift-months, end to end', () => {
  const h = useTempFolder();
  const fieldsOf = (calls: readonly FakeCall[], method: string) =>
    calls
      .filter((c) => c.form?.get('method') === method)
      .map((c) => ({
        query: c.form?.get('query') ?? null,
        quantity: c.form?.get('quantity') ?? null,
        months: c.form?.get('months') ?? null,
      }));
  const summary = (): Record<string, unknown> =>
    JSON.parse(h.staged('summary.json')) as Record<string, unknown>;

  it.each([
    ['a bad --gift-stars', [...CONFIRM, ...GIFT_ARGS, '--gift-stars', '10']],
    ['a bad --gift-months', [...CONFIRM, ...GIFT_ARGS, '--gift-months', '24']],
    ['--gift-stars without --gift-recipient', [...CONFIRM, '--gift-stars', '1000']],
  ])('%s: exits 2 before any request, no gift value printed', async (_, argv) => {
    const { code, fake, stdout, stderr } = await runRecorder(h, argv);
    expect(code).toBe(2);
    expect(fake.calls).toEqual([]);
    for (const line of [...stdout, ...stderr]) expectClean(line, giftSecretForms());
  });

  it('1000 Stars and 12 months: the gift init and the Premium gift steps ask for them', async () => {
    const argv = [...CONFIRM, ...GIFT_ARGS, '--gift-stars', '1000', '--gift-months', '12'];
    const { fake } = await runRecorder(h, argv);
    // The gift Stars init carries 1000; the owner's own Stars search keeps its empty quantity.
    expect(fieldsOf(fake.calls, 'initBuyStarsRequest')).toEqual([
      { query: null, quantity: '1000', months: null },
    ]);
    // The owner's Premium search keeps 3 months; the gift search and init ask for 12.
    expect(fieldsOf(fake.calls, 'searchPremiumGiftRecipient')).toEqual([
      { query: FAKE.username, quantity: null, months: '3' },
      { query: GIFT.username, quantity: null, months: '12' },
    ]);
    expect(fieldsOf(fake.calls, 'initGiftPremiumRequest')).toEqual([
      { query: null, quantity: null, months: '12' },
    ]);
    expect(summary()).toMatchObject({ format: 7, gift: { stars: 1_000, months: 12 } });
  });

  it('a gift run without the options records 50 and 3 in the summary', async () => {
    await runRecorder(h, [...CONFIRM, ...GIFT_ARGS]);
    expect(summary()).toMatchObject({ gift: { stars: 50, months: 3 } });
  });

  it('a run without --gift-recipient has no gift key in the summary', async () => {
    await runRecorder(h, CONFIRM);
    expect(summary()).not.toHaveProperty('gift');
  });
});
