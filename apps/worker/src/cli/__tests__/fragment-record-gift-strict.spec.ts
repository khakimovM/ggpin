import { GIFT, giftStarsInitResponse } from '../../adapters/fragment/__tests__/gift-fakes';
import type { Override } from './fake-fragment';
import { CONFIRM, expectClean, runRecorder, useTempFolder } from './record-harness';

// SA L-1: a gift init answer is free text about a third person. Even with the gift recipient's
// name fully covered, it is staged under strict text with the digit rule, so an unknown number
// (a Telegram id, say) never reaches staging.

const h = useTempFolder();
const GIFT_ARGS = ['--gift-recipient', GIFT.username, '--gift-recipient-name', GIFT.name];
const STRANGER_ID = '712345678';
const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const initWithId: Override = (call) =>
  call.form?.get('method') === 'initBuyStarsRequest' &&
  call.form.get('recipient') === GIFT.recipient
    ? json({
        ...giftStarsInitResponse(),
        user_id: Number(STRANGER_ID),
        note: `id ${STRANGER_ID.slice(0, 3)} ${STRANGER_ID.slice(3)}`,
      })
    : null;

describe('SA L-1: gift init answers are always strict, digits included', () => {
  it('a 6+ digit value in the init answer is withheld even when the name is covered', async () => {
    const { code, stdout } = await runRecorder(h, [...CONFIRM, ...GIFT_ARGS], {
      override: initWithId,
    });
    expect(code).toBe(1);
    expect(stdout).toContain(
      'fragment-record: withheld: init-buy-stars-gift.json values (4 not plain text; strict)',
    );
    const text = h.staged('init-buy-stars-gift.json');
    const init = JSON.parse(text) as {
      response: { strictText: boolean; body: Record<string, unknown> };
    };
    expect(init.response.strictText).toBe(true);
    expect(init.response.body).toMatchObject({
      user_id: 0,
      note: '<REDACTED:secret>',
      amount: '0.77',
    });
    expectClean(text, [STRANGER_ID, '345678']);
    const summary = JSON.parse(h.staged('summary.json')) as Record<string, unknown>;
    expect(summary).toMatchObject({
      names: { giftRecipientSearched: true, giftRecipientCovered: true },
    });
  });

  it('the gift link files stay as they are when the name is covered', async () => {
    const { stdout } = await runRecorder(h, [...CONFIRM, ...GIFT_ARGS]);
    expect(stdout.some((l) => l.includes('get-buy-stars-gift-link.json values'))).toBe(false);
    expect(h.staged('get-buy-stars-gift-link.json')).not.toContain('"strictText"');
  });
});
