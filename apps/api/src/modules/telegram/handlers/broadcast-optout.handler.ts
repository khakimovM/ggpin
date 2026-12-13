import { CB_BROADCAST_OPT_OUT } from '../../notifications/broadcast/broadcast-render';
import type { BotDeps } from '../bot-deps';
import type { TelegramBot } from '../bot.provider';

/**
 * «Yangiliklarni o‘chirish» under every broadcast (docs/07 «Rassilka», D-72 (11)): the user's
 * `marketingOptOut` becomes true (through UsersService, never Prisma here) and the bot confirms
 * with `bot.broadcast.optedOut`. A second press says the same again. Order and payment messages
 * are not affected.
 */
export function registerBroadcastOptOut(bot: TelegramBot, deps: BotDeps): void {
  bot.callbackQuery(CB_BROADCAST_OPT_OUT, async (ctx) => {
    try {
      await deps.users.optOutOfMarketing(ctx.user.id);
      await ctx.reply(ctx.t('bot.broadcast.optedOut'), { parse_mode: 'HTML' });
    } finally {
      await ctx.answerCallbackQuery();
    }
  });
}
