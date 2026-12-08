import ru from '@repo/i18n/ru.json';
import uz from '@repo/i18n/uz.json';
import { createHarness, makeUser } from './bot-harness';
import { callbackUpdate, textUpdate } from './updates';

const LISTED = 700_301;
const OTHER = 700_302;
const CLOSED = { BETA_MODE: 'closed', BETA_ALLOWLIST_TELEGRAM_IDS: [BigInt(LISTED)] } as const;
const users = [
  makeUser(BigInt(LISTED), { locale: 'uz' }),
  makeUser(BigInt(OTHER), { locale: 'ru' }),
];

const texts = (h: ReturnType<typeof createHarness>): string[] =>
  h.callsOf('sendMessage').map((c) => String(c.payload['text']));

// Closed beta (D-73 (12)): the bot moves no money, it explains the API's 403 BETA_CLOSED early.
// The catalog stays open, so the Mini App button is kept.
describe('bot: closed beta note', () => {
  it('/shop for an account off the allowlist: the beta note with the same shop button', async () => {
    const h = createHarness({ users, config: CLOSED });
    await h.send(textUpdate({ id: OTHER }, '/shop'));
    expect(texts(h)).toEqual([ru.bot.beta.closed]);
    expect(JSON.stringify(h.callsOf('sendMessage')[0]?.payload)).toContain('web_app');
  });

  it('/shop for an allowlisted account: the usual text', async () => {
    const h = createHarness({ users, config: CLOSED });
    await h.send(textUpdate({ id: LISTED }, '/shop'));
    expect(texts(h)).toEqual([uz.bot.shop.open]);
  });

  it('/start: the welcome, then the beta note only for an account off the allowlist', async () => {
    const h = createHarness({ users, config: CLOSED });
    await h.send(textUpdate({ id: LISTED }, '/start'));
    expect(texts(h)).toHaveLength(1);
    await h.send(textUpdate({ id: OTHER }, '/start'));
    expect(texts(h).slice(1)).toHaveLength(2);
    expect(texts(h)[2]).toBe(ru.bot.beta.closed);
  });

  it.each([{}, { BETA_MODE: 'open' } as const])('open (%j): no note for anyone', async (config) => {
    const h = createHarness({ users, config });
    await h.send(textUpdate({ id: OTHER }, '/shop'));
    await h.send(textUpdate({ id: OTHER }, '/start'));
    expect(texts(h)).not.toContain(ru.bot.beta.closed);
    expect(texts(h)[0]).toBe(ru.bot.shop.open);
  });

  describe('a new account picks its language after the first /start', () => {
    const NEW = 700_303;

    it('off the allowlist: the beta note follows the language confirmation', async () => {
      const h = createHarness({ config: CLOSED });
      await h.send(textUpdate({ id: NEW }, '/start'));
      await h.send(callbackUpdate({ id: NEW }, 'lang:uz'));
      expect(texts(h).slice(1)).toEqual([uz.bot.lang.changed, uz.bot.beta.closed]);
    });

    it('on the allowlist: no note', async () => {
      const h = createHarness({
        config: { BETA_MODE: 'closed', BETA_ALLOWLIST_TELEGRAM_IDS: [BigInt(NEW)] },
      });
      await h.send(textUpdate({ id: NEW }, '/start'));
      await h.send(callbackUpdate({ id: NEW }, 'lang:uz'));
      expect(texts(h)).not.toContain(uz.bot.beta.closed);
    });

    it('open: no note', async () => {
      const h = createHarness({ config: { BETA_MODE: 'open' } });
      await h.send(textUpdate({ id: NEW }, '/start'));
      await h.send(callbackUpdate({ id: NEW }, 'lang:ru'));
      expect(texts(h)).not.toContain(ru.bot.beta.closed);
      expect(texts(h)).toContain(ru.bot.lang.changed);
    });
  });
});
