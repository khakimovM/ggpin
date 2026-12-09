import { describe, expect, it } from 'vitest';
import {
  API_ONLY_NOTIFY_ALERTS,
  BANKFEED_NOTIFY_ALERTS,
  BankFeedAlertKindSchema,
  FULFILLMENT_NOTIFY_ALERTS,
  FulfillmentAlertKindSchema,
  NOTIFY_QUEUE_OF,
  PaymentReviewKindSchema,
  PriceAlertKindSchema,
  RewardAlertKindSchema,
  QUEUES,
  WORKER_NOTIFY_KINDS,
  notifyAdmission,
  notifyJobId,
  reviewAlertOf,
  workerMayNotify,
  type NotifyJob,
} from './index';

const ALL_ALERTS = [
  ...new Set([
    ...BankFeedAlertKindSchema.options,
    ...FulfillmentAlertKindSchema.options,
    ...RewardAlertKindSchema.options,
    ...PriceAlertKindSchema.options,
  ]),
];

describe('notify producers (P11-S6 variant E)', () => {
  it('each producer has its own notify queue', () => {
    expect(NOTIFY_QUEUE_OF).toEqual({
      api: QUEUES.NOTIFY,
      fulfillment: QUEUES.NOTIFY_FULFILLMENT,
      bankfeed: QUEUES.NOTIFY_BANKFEED,
    });
  });

  // Dedupe across queues: a job id is made from (kind, alert, refId), so two producers can only
  // build the same id when they share a kind. The two worker roles never do.
  it('fulfillment and bankfeed share no alert and no customer kind', () => {
    const fulfillment = new Set<string>(FULFILLMENT_NOTIFY_ALERTS);
    expect(BANKFEED_NOTIFY_ALERTS.filter((a) => fulfillment.has(a))).toEqual([]);
    const kinds = new Set<string>(WORKER_NOTIFY_KINDS.fulfillment);
    expect(WORKER_NOTIFY_KINDS.bankfeed.filter((k) => kinds.has(k))).toEqual([]);
  });

  it('every owner alert kind is in exactly one list (a new kind needs a decision)', () => {
    const lists = [FULFILLMENT_NOTIFY_ALERTS, BANKFEED_NOTIFY_ALERTS, API_ONLY_NOTIFY_ALERTS];
    for (const alert of ALL_ALERTS) {
      const homes = lists.filter((list) => (list as readonly string[]).includes(alert));
      expect({ alert, homes: homes.length }).toEqual({ alert, homes: 1 });
    }
    expect(lists.flat().length).toBe(ALL_ALERTS.length);
  });

  it('every review alert the matcher raises is allowed from bankfeed', () => {
    const notes = [null, 'TITLE_UNKNOWN', 'SENDER_MISMATCH', 'TEXT_HASH_MISMATCH'];
    const more = ['PROCESSING_FAILED', 'AMOUNT_REALLOCATED', 'LATE_STORED', 'MANUAL_CREDIT_SEEN'];
    for (const kind of PaymentReviewKindSchema.options) {
      for (const note of [...notes, ...more]) {
        for (const onCard of [true, false]) {
          const alert = reviewAlertOf(kind, note, onCard);
          expect(BANKFEED_NOTIFY_ALERTS as readonly string[]).toContain(alert);
        }
      }
    }
  });

  it.each([
    ['ORDER_ACCEPTED', 'fulfillment'],
    ['ORDER_ACCEPTED', 'bankfeed'],
    ['ORDER_DELIVERED', 'bankfeed'],
    ['TOPUP_CREDITED', 'fulfillment'],
    // The admin order outcomes (p9 S10h): only the api queues them.
    ['ORDER_CANCELLED', 'fulfillment'],
    ['ORDER_REFUNDED_AFTER_DELIVERY', 'fulfillment'],
    ['ORDER_PARTIAL_REFUND', 'fulfillment'],
    ['ORDER_CANCELLED', 'bankfeed'],
    // Phase 10: the referral bonus notice is the fulfillment role's; a bonus code is the api's.
    ['REFERRAL_BONUS', 'bankfeed'],
    ['BONUS_REDEEMED', 'fulfillment'],
    ['BONUS_REDEEMED', 'bankfeed'],
  ] as const)('refuses %s from %s', (kind, producer) => {
    expect(workerMayNotify(producer, { kind, refId: 'r1' })).toBe(false);
  });

  it.each(['workerDown', 'bankfeedDown', 'queueStuck', 'walletFrozen', 'cardDraining'] as const)(
    'refuses the api-only alert %s from both worker roles',
    (alert) => {
      for (const producer of ['fulfillment', 'bankfeed'] as const) {
        expect(workerMayNotify(producer, { kind: 'OWNER_ALERT', alert, refId: 'r1' })).toBe(false);
      }
    },
  );

  it('fragmentAdapterDown (S8 round 2): from fulfillment only, no longer api-only', () => {
    const job = {
      kind: 'OWNER_ALERT',
      alert: 'fragmentAdapterDown',
      refId: 'SHAPE_21915',
    } as const;
    expect(workerMayNotify('fulfillment', job)).toBe(true);
    expect(workerMayNotify('bankfeed', job)).toBe(false);
    expect(API_ONLY_NOTIFY_ALERTS as readonly string[]).not.toContain('fragmentAdapterDown');
  });

  it('allows what each role queues', () => {
    expect(workerMayNotify('fulfillment', { kind: 'ORDER_DELIVERED', refId: 'o1' })).toBe(true);
    expect(
      workerMayNotify('fulfillment', { kind: 'OWNER_ALERT', alert: 'adminAction', refId: 'a1' }),
    ).toBe(true);
    expect(workerMayNotify('bankfeed', { kind: 'TOPUP_LATE_CREDITED', refId: 'p1' })).toBe(true);
    expect(workerMayNotify('bankfeed', { kind: 'OWNER_ALERT', alert: 'debit', refId: 'm1' })).toBe(
      true,
    );
    expect(
      workerMayNotify('bankfeed', { kind: 'OWNER_ALERT', alert: 'adminAction', refId: 'a1' }),
    ).toBe(false);
  });

  it('allows the delivery reward notices from fulfillment only (phase 10 S3)', () => {
    const settings = {
      kind: 'OWNER_ALERT',
      alert: 'rewardsSettingsInvalid',
      refId: '20261130',
    } as const;
    expect(workerMayNotify('fulfillment', { kind: 'REFERRAL_BONUS', refId: 'o1' })).toBe(true);
    expect(workerMayNotify('fulfillment', settings)).toBe(true);
    expect(workerMayNotify('bankfeed', settings)).toBe(false);
  });
});

describe('notifyAdmission', () => {
  const job: NotifyJob = { kind: 'OWNER_ALERT', alert: 'reviewResolved', refId: 'o1_a1' };
  const id = notifyJobId(job);
  const asked: string[] = [];
  const api =
    (has: boolean) =>
    (jobId: string): Promise<boolean> => {
      asked.push(jobId);
      return Promise.resolve(has);
    };

  it('drops the worker copy when the api queue holds the same id', async () => {
    expect(await notifyAdmission('fulfillment', id, job, api(true))).toBe('api-has-it');
  });

  it('renders the worker copy when the api queue has no such job', async () => {
    expect(await notifyAdmission('fulfillment', id, job, api(false))).toBe('render');
  });

  it('refuses a job whose id is not the id of its data, without asking the api queue', async () => {
    asked.length = 0;
    expect(await notifyAdmission('fulfillment', `${id}x`, job, api(false))).toBe('id-mismatch');
    expect(await notifyAdmission('fulfillment', undefined, job, api(false))).toBe('id-mismatch');
    expect(asked).toEqual([]);
  });

  it('refuses a kind the producer never queues, without asking the api queue', async () => {
    asked.length = 0;
    const forged: NotifyJob = { kind: 'OWNER_ALERT', alert: 'workerDown', refId: '1' };
    expect(await notifyAdmission('bankfeed', notifyJobId(forged), forged, api(false))).toBe(
      'not-allowed',
    );
    expect(asked).toEqual([]);
  });
});
