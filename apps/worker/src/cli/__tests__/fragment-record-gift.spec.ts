import { readdirSync } from 'node:fs';
import { FAKE, FRAGMENT_PAY_ADDRESS } from '../../adapters/fragment/__tests__/fragment-fakes';
import {
  GIFT,
  giftFoundResponse,
  giftPremiumLinkResponse,
  giftSecretForms,
  giftStarsLinkResponse,
} from '../../adapters/fragment/__tests__/gift-fakes';
import { PREMIUM_PAY_ADDRESS } from '../../adapters/fragment/__tests__/premium-fakes';
import { NO_TON_SENT } from '../fragment-record-main';
import type { FakeCall, Override } from './fake-fragment';
import { CONFIRM, expectClean, runRecorder, useTempFolder } from './record-harness';

// --gift-recipient: Stars and Premium prepared for ANOTHER account (myself=false), the shape
// production sends. The owner's own searches stay; the owner's own purchase steps are not run.
// The gift recipient is a third person: none of its values reaches staging or the console.

const h = useTempFolder();
const GIFT_ARGS = ['--gift-recipient', GIFT.username, '--gift-recipient-name', GIFT.name];
const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const method = (call: FakeCall): string | null => call.form?.get('method') ?? null;
const isGiftSearch = (call: FakeCall): boolean => call.form?.get('query') === GIFT.username;
const giftSearchAnswer =
  (body: unknown): Override =>
  (call) =>
    isGiftSearch(call) ? json(body) : null;
const summaryOf = (): Record<string, unknown> =>
  JSON.parse(h.staged('summary.json')) as Record<string, unknown>;
const run = (override?: Override) =>
  runRecorder(h, [...CONFIRM, ...GIFT_ARGS], override === undefined ? {} : { override });

function expectNoGiftAnywhere(lines: readonly string[]): void {
  for (const file of readdirSync(h.stagingDir())) {
    expectClean(h.staged(file), [FAKE.telegramId, ...giftSecretForms()]);
  }
  for (const line of lines) expectClean(line, [h.base(), ...giftSecretForms()]);
}

describe('--gift-recipient: the steps', () => {
  it('runs the gift steps in order and never the owner’s own purchase steps', async () => {
    const { code, fake, stdout } = await run();
    // SA L-1: the gift init answers are always strict, so a gift run ends with exit 1.
    expect(code).toBe(1);
    expect(stdout.filter((l) => l.includes('withheld:'))).toEqual([
      'fragment-record: withheld: init-buy-stars-gift.json values (3 not plain text; strict)',
      'fragment-record: withheld: init-gift-premium-gift.json values (1 not plain text; strict)',
    ]);
    expect(fake.apiMethods()).toEqual([
      'searchStarsRecipient',
      'searchStarsRecipient',
      'initBuyStarsRequest',
      'getBuyStarsLink',
      'searchPremiumGiftRecipient',
      'searchPremiumGiftRecipient',
      'initGiftPremiumRequest',
      'getGiftPremiumLink',
    ]);
    const api = fake.calls.filter((c) => c.form !== null);
    expect(api.map((c) => c.form?.get('query') ?? null)).toEqual([
      FAKE.username,
      GIFT.username,
      null,
      null,
      FAKE.username,
      GIFT.username,
      null,
      null,
    ]);
    const [, giftStars, starsInit, starsLink, , giftPremium, premiumInit, premiumLink] = api;
    expect(giftStars?.form?.get('quantity')).toBe('');
    expect(starsInit?.form?.get('recipient')).toBe(GIFT.recipient);
    expect(starsInit?.form?.get('quantity')).toBe('50');
    expect(starsInit?.form?.get('payment_method')).toBe('ton');
    expect(starsLink?.form?.get('id')).toBe(GIFT.starsReqId);
    expect(giftPremium?.form?.get('months')).toBe('3');
    expect(premiumInit?.form?.get('recipient')).toBe(GIFT.recipient);
    expect(premiumInit?.form?.get('months')).toBe('3');
    expect(premiumLink?.form?.get('id')).toBe(GIFT.premiumReqId);
    // The owner's recipient id is never sent to a purchase method.
    for (const call of [starsInit, premiumInit]) {
      expect(call?.form?.get('recipient')).not.toBe(FAKE.recipient);
    }
    expect(stdout).toContain(
      'fragment-record: init-buy-stars, get-buy-stars-link skipped: --gift-recipient given',
    );
    expect(stdout).toContain(
      'fragment-record: init-gift-premium, get-gift-premium-link skipped: --gift-recipient given',
    );
    expect(stdout.at(-1)).toBe(`fragment-record: ${NO_TON_SENT}`);
  });

  it('writes raw files in step order and stages each step once', async () => {
    await run();
    expect(readdirSync(h.rawDir()).sort()).toEqual([
      '01-page-logged-in.json',
      '02-search-stars-recipient.json',
      '03-search-stars-gift-recipient.json',
      '04-init-buy-stars-gift.json',
      '05-get-buy-stars-gift-link.json',
      '06-page-premium-gift.json',
      '07-search-premium-recipient.json',
      '08-search-premium-gift-recipient.json',
      '09-init-gift-premium-gift.json',
      '10-get-gift-premium-gift-link.json',
      '11-page-logged-out.json',
    ]);
    const staged = readdirSync(h.stagingDir());
    for (const own of ['init-buy-stars.json', 'init-gift-premium.json']) {
      expect(staged).not.toContain(own);
    }
    expect(staged).toContain('get-gift-premium-gift-link.json');
  });

  it('summary: format 7, gift quantities, pay addresses and payloads, gift names checked', async () => {
    await run();
    expect(summaryOf()).toMatchObject({
      format: 7,
      tonSent: false,
      stoppedBy: null,
      skipped: [
        'init-buy-stars',
        'get-buy-stars-link',
        'search-premium-holder',
        'init-gift-premium',
        'get-gift-premium-link',
      ],
      payAddresses: {
        stars: [],
        premium: [],
        starsGift: [FRAGMENT_PAY_ADDRESS],
        premiumGift: [PREMIUM_PAY_ADDRESS],
      },
      linkPayloads: {
        stars: [],
        premium: [],
        starsGift: [{ bocMagic: true }],
        premiumGift: [{ bocMagic: true }],
      },
      names: {
        ownerCovered: true,
        holderSearched: false,
        giftRecipientSearched: true,
        giftRecipientCovered: true,
      },
    });
  });

  it('without the option: no gift step and no gift key in the summary', async () => {
    const { code, fake } = await runRecorder(h, CONFIRM);
    expect(code).toBe(0);
    expect(fake.calls.some(isGiftSearch)).toBe(false);
    expect(readdirSync(h.rawDir()).some((f) => f.includes('gift-recipient'))).toBe(false);
    const summary = summaryOf();
    const keysOf = (key: string): string[] => {
      const value = summary[key];
      return typeof value === 'object' && value !== null ? Object.keys(value) : [];
    };
    expect(summary['format']).toBe(7);
    expect(keysOf('payAddresses')).toEqual(['stars', 'premium']);
    expect(keysOf('linkPayloads')).toEqual(['stars', 'premium']);
    expect(keysOf('names')).toEqual(['ownerCovered', 'holderSearched', 'holderCovered']);
  });
});

describe('--gift-recipient: redaction', () => {
  it('no gift value reaches staging or the console; the pay addresses are kept', async () => {
    const { stdout, stderr } = await run();
    expectNoGiftAnywhere([...stdout, ...stderr]);
    const search = h.staged('search-stars-gift-recipient.json');
    expect(search).toContain('"query": "<REDACTED:username>"');
    expect(search).toContain('"strictText": true');
    const init = h.staged('init-buy-stars-gift.json');
    expect(init).toContain('"strictText": true');
    expect(init).toContain('"button": "<REDACTED:secret>"');
    expect(init).toContain('"amount": "0.77"');
    expect(init).toContain('"recipient": "<REDACTED:recipient>"');
    expect(h.staged('get-buy-stars-gift-link.json')).toContain(FRAGMENT_PAY_ADDRESS);
    expect(h.staged('get-gift-premium-gift-link.json')).toContain(PREMIUM_PAY_ADDRESS);
    expect(h.staged('get-gift-premium-gift-link.json')).toContain('"from": "<REDACTED:address>"');
  });

  it('a gift name the answers do not show: purchase files under strict text, exit 1', async () => {
    const { code, stdout } = await run(giftSearchAnswer(giftFoundResponse('Boshqa Odam')));
    expect(code).toBe(1);
    expect(stdout).toContain(
      'fragment-record: withheld: get-buy-stars-gift-link.json values (2 gift recipient name not ' +
        'covered by --gift-recipient-name; strict)',
    );
    const link = JSON.parse(h.staged('get-buy-stars-gift-link.json')) as {
      response: { strictText: boolean };
    };
    expect(link.response.strictText).toBe(true);
    const init = JSON.parse(h.staged('init-buy-stars-gift.json')) as {
      response: { strictText: boolean; body: Record<string, unknown> };
    };
    expect(init.response.strictText).toBe(true);
    expect(init.response.body).toMatchObject({
      content: '<REDACTED:secret>',
      button: '<REDACTED:secret>',
    });
    expect(summaryOf()).toMatchObject({
      names: { giftRecipientSearched: true, giftRecipientCovered: false },
    });
    for (const file of readdirSync(h.stagingDir())) {
      expect(h.staged(file)).not.toContain('Boshqa');
      expect(h.staged(file)).not.toContain('Odam');
    }
    expectNoGiftAnywhere(stdout);
  });

  it('a gift name only partly shown (likely mistyped): nothing staged, exit 1', async () => {
    const { code, stdout } = await run(giftSearchAnswer(giftFoundResponse('Sardor Rahimovv')));
    expect(code).toBe(1);
    expect(stdout).toContain(
      'fragment-record: nothing staged: gift recipient name 1 partly found (check --gift-recipient-name)',
    );
    expect(readdirSync(h.stagingDir())).toEqual([]);
    expectNoGiftAnywhere(stdout);
  });
});

describe('--gift-recipient: the link answers and missing values', () => {
  const linkAnswer =
    (name: string, body: unknown): Override =>
    (call) =>
      method(call) === name && call.form?.get('id')?.startsWith('fakeReqGift') === true
        ? json(body)
        : null;

  it('Stars: a second message stops the run and keeps no gift address', async () => {
    const two = giftStarsLinkResponse();
    (two['transaction'] as { messages: unknown[] }).messages.push({
      address: FRAGMENT_PAY_ADDRESS,
      amount: '1',
      payload: '',
    });
    const { code, fake, stdout } = await run(linkAnswer('getBuyStarsLink', two));
    expect(code).toBe(1);
    expect(stdout).toContain(
      'fragment-record: stopped early: the stars gift link response does not hold exactly one message',
    );
    expect(fake.apiMethods()).not.toContain('searchPremiumGiftRecipient');
    expect(summaryOf()).toMatchObject({ payAddresses: { starsGift: [] } });
    expectNoGiftAnywhere(stdout);
  });

  it('Premium: no message stops the run; the Stars gift address is kept', async () => {
    const none = giftPremiumLinkResponse();
    (none['transaction'] as { messages: unknown[] }).messages.length = 0;
    const { code, stdout } = await run(linkAnswer('getGiftPremiumLink', none));
    expect(code).toBe(1);
    expect(stdout).toContain(
      'fragment-record: stopped early: the premium gift link response does not hold exactly one message',
    );
    expect(summaryOf()).toMatchObject({
      payAddresses: { starsGift: [FRAGMENT_PAY_ADDRESS], premiumGift: [] },
    });
    expectNoGiftAnywhere(stdout);
  });

  it('no recipient in the gift searches: init and link skipped, never guessed', async () => {
    const { fake, stdout } = await run(giftSearchAnswer({ ok: false, error: 'User not found' }));
    expect(fake.apiMethods()).toEqual([
      'searchStarsRecipient',
      'searchStarsRecipient',
      'searchPremiumGiftRecipient',
      'searchPremiumGiftRecipient',
    ]);
    expect(stdout).toContain(
      'fragment-record: init-buy-stars-gift, get-buy-stars-gift-link skipped: no recipient in the gift search response',
    );
    expect(summaryOf()).toMatchObject({
      skipped: [
        'init-buy-stars',
        'get-buy-stars-link',
        'init-buy-stars-gift',
        'get-buy-stars-gift-link',
        'search-premium-holder',
        'init-gift-premium',
        'get-gift-premium-link',
        'init-gift-premium-gift',
        'get-gift-premium-gift-link',
      ],
      names: { giftRecipientSearched: true, giftRecipientCovered: false },
    });
  });

  it('no req_id in a gift init answer: its link is skipped', async () => {
    const noReq: Override = (call) =>
      method(call) === 'initBuyStarsRequest' ? json({ error: 'Access denied' }) : null;
    const { fake, stdout } = await run(noReq);
    expect(fake.apiMethods()).not.toContain('getBuyStarsLink');
    expect(fake.apiMethods()).toContain('getGiftPremiumLink');
    expect(stdout).toContain(
      'fragment-record: get-buy-stars-gift-link skipped: no req_id in the gift init response',
    );
  });
});
