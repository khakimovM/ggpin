import { Logger } from '@nestjs/common';
import { tgOutboxJobSchema, type TgOutboxJob } from '@repo/shared';
import { UnrecoverableError } from 'bullmq';
import { buildTestEnv } from '../../../config/__tests__/test-env';
import type { FulfillmentAlertRenderer } from '../fulfillment-alert.renderer';
import type { NotifySourcesRepository } from '../notify-sources.repository';
import { NotifyConsumer } from '../notify.consumer';
import type { OrderNotifyRenderer } from '../order-notify.renderer';
import type { OwnerAlertRenderer } from '../owner-alert.renderer';
import { ReferralBonusRenderer, RewardSourceMissingError } from '../referral-bonus.renderer';
import type { TgOutboxEnqueuer } from '../tg-outbox.enqueuer';

// Phase 10 S3: the inviter's REFERRAL_BONUS message. Synthetic ids and amounts only; the amount
// goes through moneyText as in production and is NFKC-normalised for the snapshot.

type RewardRow = NonNullable<Awaited<ReturnType<NotifySourcesRepository['orderReward']>>>;

function reward(over: Partial<RewardRow> = {}): RewardRow {
  return {
    referralTiyin: 1_250_000n,
    order: { status: 'DELIVERED' },
    referrer: { telegramId: 4242n, locale: 'uz', botBlockedAt: null },
    ...over,
  };
}

function sourcesOf(row: RewardRow | null): NotifySourcesRepository {
  return { orderReward: () => Promise.resolve(row) } as unknown as NotifySourcesRepository;
}

const norm = (job: TgOutboxJob): TgOutboxJob => ({ ...job, text: job.text.normalize('NFKC') });

describe('ReferralBonusRenderer', () => {
  it.each(['uz', 'ru'] as const)(
    '%s: the inviter gets the bonus text (snapshot)',
    async (locale) => {
      const renderer = new ReferralBonusRenderer(
        sourcesOf(reward({ referrer: { telegramId: 4242n, locale, botBlockedAt: null } })),
      );
      const result = await renderer.render('cmorder1abc');
      if (result.kind !== 'message') throw new Error(`expected a message, got ${result.kind}`);
      expect(result.job.chatId).toBe('4242');
      expect(result.job.replyMarkup).toBeUndefined();
      expect(norm(tgOutboxJobSchema.parse(result.job))).toMatchSnapshot();
    },
  );

  it('a missing OrderReward cannot be rendered', async () => {
    const renderer = new ReferralBonusRenderer(sourcesOf(null));
    await expect(renderer.render('cmgone1abc')).rejects.toBeInstanceOf(RewardSourceMissingError);
  });

  it.each([
    ['no inviter', reward({ referrer: null }), 'skipped-stale'],
    ['bonus 0 (cap, rate 0, blocked inviter)', reward({ referralTiyin: 0n }), 'skipped-stale'],
    ['order refunded meanwhile', reward({ order: { status: 'REFUNDED' } }), 'skipped-reversed'],
    [
      'inviter blocked the bot',
      reward({ referrer: { telegramId: 4242n, locale: 'ru', botBlockedAt: new Date(0) } }),
      'skipped-blocked',
    ],
  ] as const)('%s: no message', async (_name, row, outcome) => {
    const result = await new ReferralBonusRenderer(sourcesOf(row)).render('cmorder1abc');
    expect(result).toEqual({ kind: outcome });
  });
});

describe('NotifyConsumer routes REFERRAL_BONUS', () => {
  let info: jest.SpyInstance;
  beforeEach(() => {
    info = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  function consumerOf(row: RewardRow | null) {
    const sent: { id: string; job: TgOutboxJob }[] = [];
    const outbox = {
      enqueue: (id: string, job: TgOutboxJob) => {
        sent.push({ id, job });
        return Promise.resolve();
      },
    } as unknown as TgOutboxEnqueuer;
    const sources = sourcesOf(row);
    const consumer = new NotifyConsumer(
      sources,
      {} as OwnerAlertRenderer,
      outbox,
      buildTestEnv({}),
      {} as OrderNotifyRenderer,
      {} as FulfillmentAlertRenderer,
      { now: () => new Date() },
      new ReferralBonusRenderer(sources),
    );
    return { consumer, sent };
  }

  it('queues ONE outbox message under the notify job id', async () => {
    const { consumer, sent } = consumerOf(reward());
    const data = { kind: 'REFERRAL_BONUS', refId: 'cmorder1abc' } as const;
    await expect(consumer.handle({ id: 'n1', data }, 'api')).resolves.toBe('queued');
    await expect(consumer.handle({ id: 'n1', data }, 'api')).resolves.toBe('queued');
    expect(new Set(sent.map((s) => s.id))).toEqual(new Set(['referral-cmorder1abc']));
    expect(info).toHaveBeenCalledWith('job=n1 outcome=queued');
  });

  it('a skip completes the job, nothing queued', async () => {
    const { consumer, sent } = consumerOf(reward({ referralTiyin: 0n }));
    const data = { kind: 'REFERRAL_BONUS', refId: 'cmorder1abc' } as const;
    await expect(consumer.handle({ id: 'n1', data }, 'api')).resolves.toBe('skipped-stale');
    expect(sent).toEqual([]);
  });

  it('a missing OrderReward fails for good', async () => {
    const { consumer, sent } = consumerOf(null);
    const data = { kind: 'REFERRAL_BONUS', refId: 'cmgone1abc' } as const;
    await expect(consumer.handle({ id: 'n1', data }, 'api')).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(sent).toEqual([]);
    expect(info).toHaveBeenCalledWith('job=n1 outcome=source-missing');
  });
});
