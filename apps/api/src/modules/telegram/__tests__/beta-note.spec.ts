import ru from '@repo/i18n/ru.json';
import uz from '@repo/i18n/uz.json';
import { BRAND } from '@repo/shared';
import { createHarness, makeUser } from './bot-harness';
import { callbackUpdate, textUpdate } from './updates';

const LISTED = 700_301;
const OTHER = 700_302;
const CLOSED = { BETA_MODE: 'closed', BETA_ALLOWLIST_TELEGRAM_IDS: [BigInt(LISTED)] } as const;
const users = [
  makeUser(BigInt(LISTED), { locale: 'uz' }),
  makeUser(BigInt(OTHER), { locale: 'ru' }),
];

// K9: the brand comes from BRAND, not from the catalog text.
const note = {
  uz: uz.bot.beta.closed.replace('{brand}', BRAND.name),
  ru: ru.bot.beta.closed.replace('{brand}', BRAND.name),
};

const texts = (h: ReturnType<typeof createHarness>): string[] =>
  h.callsOf('sendMessage').map((c) => String(c.payload['text']));

// Closed beta (D-73 (12)): the bot moves no money, it explains the API's 403 BETA_CLOSED early.
// The catalog stays open, so the Mini App button is kept.
describe('bot: closed beta note', () => {
  it('/shop for an account off the allowlist: the beta note with the same shop button', async () => {
    const h = createHarness({ users, config: CLOSED });
    await h.send(textUpdate({ id: OTHER }, '/shop'));
    expect(texts(h)).toEqual([note.ru]);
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
    expect(texts(h)[2]).toBe(note.ru);
  });

  it.each([{}, { BETA_MODE: 'open' } as const])('open (%j): no note for anyone', async (config) => {
    const h = createHarness({ users, config });
    await h.send(textUpdate({ id: OTHER }, '/shop'));
    await h.send(textUpdate({ id: OTHER }, '/start'));
    expect(texts(h)).not.toContain(note.ru);
    expect(texts(h)[0]).toBe(ru.bot.shop.open);
  });

  describe('a new account picks its language after the first /start', () => {
    const NEW = 700_303;

    it('off the allowlist: the beta note follows the language confirmation', async () => {
      const h = createHarness({ config: CLOSED });
      await h.send(textUpdate({ id: NEW }, '/start'));
      await h.send(callbackUpdate({ id: NEW }, 'lang:first:uz'));
      expect(texts(h).slice(1)).toEqual([uz.bot.lang.changed, note.uz]);
    });

    it('on the allowlist: no note', async () => {
      const h = createHarness({
        config: { BETA_MODE: 'closed', BETA_ALLOWLIST_TELEGRAM_IDS: [BigInt(NEW)] },
      });
      await h.send(textUpdate({ id: NEW }, '/start'));
      await h.send(callbackUpdate({ id: NEW }, 'lang:first:uz'));
      expect(texts(h)).not.toContain(note.uz);
    });

    it('open: no note', async () => {
      const h = createHarness({ config: { BETA_MODE: 'open' } });
      await h.send(textUpdate({ id: NEW }, '/start'));
      await h.send(callbackUpdate({ id: NEW }, 'lang:first:ru'));
      expect(texts(h)).not.toContain(note.ru);
      expect(texts(h)).toContain(ru.bot.lang.changed);
    });

    it('B-L1: replaying the old first-choice button does not repeat the note', async () => {
      const h = createHarness({ config: CLOSED });
      await h.send(textUpdate({ id: NEW }, '/start'));
      await h.send(callbackUpdate({ id: NEW }, 'lang:first:uz'));
      await h.send(callbackUpdate({ id: NEW }, 'lang:first:ru'));
      expect(texts(h).filter((t) => t === note.uz || t === note.ru)).toEqual([note.uz]);
      // The replay still changes the language like a normal choice.
      expect(texts(h)).toContain(ru.bot.lang.changed);
      expect(h.store.get(BigInt(NEW))?.locale).toBe('ru');
    });

    it('B-L1: a normal change before any first press does not use up the first one', async () => {
      const h = createHarness({ config: CLOSED });
      await h.send(textUpdate({ id: NEW }, '/start'));
      await h.send(callbackUpdate({ id: NEW }, 'lang:ru'));
      expect(texts(h)).not.toContain(note.ru);
      await h.send(callbackUpdate({ id: NEW }, 'lang:first:uz'));
      expect(texts(h)).toContain(note.uz);
    });

    it('the first /start picker says its choice is the first one', async () => {
      const h = createHarness({ config: CLOSED });
      await h.send(textUpdate({ id: NEW }, '/start'));
      const picker = JSON.stringify(h.callsOf('sendMessage')[0]?.payload);
      expect(picker).toContain('"lang:first:uz"');
      expect(picker).toContain('"lang:first:ru"');
    });
  });

  // K9: the note follows the FIRST language choice only; /lang later is not a reason to repeat it.
  describe('a later language change', () => {
    it('off the allowlist: /lang -> ru confirms without the note', async () => {
      const h = createHarness({ users, config: CLOSED });
      await h.send(textUpdate({ id: OTHER }, '/lang'));
      await h.send(callbackUpdate({ id: OTHER }, 'lang:ru'));
      expect(texts(h).slice(1)).toEqual([ru.bot.lang.changed]);
      // The /lang picker is not the first one.
      expect(JSON.stringify(h.callsOf('sendMessage')[0]?.payload)).not.toContain('lang:first:');
    });

    it('the start keyboard language button opens a picker that is not the first one', async () => {
      const h = createHarness({ users, config: CLOSED });
      await h.send(callbackUpdate({ id: OTHER }, 'lang:menu'));
      await h.send(callbackUpdate({ id: OTHER }, 'lang:uz'));
      expect(texts(h).slice(1)).toEqual([uz.bot.lang.changed]);
    });
  });

  it('the note names the brand from BRAND (K9)', async () => {
    const h = createHarness({ users, config: CLOSED });
    await h.send(textUpdate({ id: OTHER }, '/shop'));
    expect(texts(h)[0]).toContain(BRAND.name);
    expect(texts(h)[0]).not.toContain('{brand}');
  });
});
