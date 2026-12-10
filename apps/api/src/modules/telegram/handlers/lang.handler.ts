import { betaClosedFor, betaClosedText } from '../beta-note';
import type { BotDeps } from '../bot-deps';
import type { TelegramBot } from '../bot.provider';
import { languageKeyboard, parseLangCallback, startKeyboard } from '../keyboards';

export function registerLang(bot: TelegramBot, deps: BotDeps): void {
  bot.command('lang', async (ctx) => {
    await ctx.reply(ctx.t('bot.lang.prompt'), {
      parse_mode: 'HTML',
      reply_markup: languageKeyboard(ctx),
    });
  });

  bot.callbackQuery(/^lang:/, async (ctx) => {
    try {
      const choice = parseLangCallback(ctx.callbackQuery.data);
      if (choice === null) return;
      if (choice.kind === 'menu') {
        await ctx.reply(ctx.t('bot.lang.prompt'), {
          parse_mode: 'HTML',
          reply_markup: languageKeyboard(ctx),
        });
        return;
      }
      const me = await deps.users.updateLocale(ctx.user.id, choice.locale);
      ctx.locale = me.locale;
      await ctx.reply(ctx.t('bot.lang.changed'), {
        parse_mode: 'HTML',
        reply_markup: startKeyboard(ctx, deps.config),
      });
      // A new user's first /start ends here (language picker), not in sendWelcome: the closed
      // beta note must reach them too (D-73 (12)). Only after that first choice (the picker of
      // the first /start): a later /lang change is not a reason to repeat it (K9), nor is a
      // replay of the old button (B-L1: claim is true once per account).
      if (
        choice.first &&
        betaClosedFor(deps.config, ctx.user.telegramId) &&
        (await deps.firstChoice.claim(ctx.user.telegramId))
      ) {
        await ctx.reply(betaClosedText(ctx), { parse_mode: 'HTML' });
      }
      if (ctx.chat !== undefined) await deps.menu.setForChat(ctx.chat.id, ctx.locale);
    } finally {
      await ctx.answerCallbackQuery();
    }
  });
}
