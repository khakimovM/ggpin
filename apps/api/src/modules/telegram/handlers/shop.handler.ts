import { betaClosedFor, betaClosedText } from '../beta-note';
import type { BotDeps } from '../bot-deps';
import type { TelegramBot } from '../bot.provider';
import { shopKeyboard } from '../keyboards';

export function registerShop(bot: TelegramBot, deps: BotDeps): void {
  bot.command('shop', async (ctx) => {
    const keyboard = shopKeyboard(ctx, deps.config);
    if (keyboard === undefined) {
      await ctx.reply(ctx.t('bot.shop.unavailable'), { parse_mode: 'HTML' });
      return;
    }
    // Closed beta: the catalog stays open (same button), the text says buying is invite-only.
    const text = betaClosedFor(deps.config, ctx.user.telegramId)
      ? betaClosedText(ctx)
      : ctx.t('bot.shop.open');
    await ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
  });
}
