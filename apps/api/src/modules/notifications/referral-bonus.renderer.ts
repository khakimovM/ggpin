import { Injectable } from '@nestjs/common';
import type { TgOutboxJob } from '@repo/shared';
import { translate } from '../../common/i18n/translate';
import { NotifySourcesRepository } from './notify-sources.repository';
import { moneyText } from './owner-alert.renderer';

/** Why a referral bonus message was not queued (the consumer logs it as the job's outcome). */
export type ReferralBonusSkip = 'skipped-blocked' | 'skipped-stale' | 'skipped-reversed';

export type ReferralBonusResult =
  { readonly kind: 'message'; readonly job: TgOutboxJob } | { readonly kind: ReferralBonusSkip };

/** The OrderReward of a REFERRAL_BONUS job is gone: it cannot be rendered (never retried). */
export class RewardSourceMissingError extends Error {
  constructor() {
    super('order reward of the notification is missing');
    this.name = 'RewardSourceMissingError';
  }
}

/**
 * The inviter's "your friend bought something" message (phase 10 S3, docs/07: `REFERRAL_BONUS`,
 * job id `referral-<orderId>`), in the inviter's language. Everything comes from the OrderReward
 * row of the order (the job carries the order id only): the addressee is its `referrerId`, the
 * amount its `referralTiyin`, never recomputed. No message for a bonus of 0 (a skip: daily cap,
 * rate 0, blocked inviter), for an order refunded meanwhile (the bonus is being taken back, D-72
 * (7) sends nothing about that) or to an inviter who blocked the bot. The buyer is not named:
 * the inviter learns that a friend bought, not who or what.
 */
@Injectable()
export class ReferralBonusRenderer {
  constructor(private readonly sources: NotifySourcesRepository) {}

  async render(orderId: string): Promise<ReferralBonusResult> {
    const reward = await this.sources.orderReward(orderId);
    if (reward === null) throw new RewardSourceMissingError();
    const inviter = reward.referrer;
    if (inviter === null || reward.referralTiyin <= 0n) return { kind: 'skipped-stale' };
    if (reward.order.status === 'REFUNDED') return { kind: 'skipped-reversed' };
    if (inviter.botBlockedAt !== null) return { kind: 'skipped-blocked' };
    const amount = moneyText(reward.referralTiyin, inviter.locale);
    return {
      kind: 'message',
      job: {
        chatId: inviter.telegramId.toString(),
        text: translate(inviter.locale, 'bot.referral.bonus', { amount }),
      },
    };
  }
}
