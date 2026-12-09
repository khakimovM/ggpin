import { describe, expect, it } from 'vitest';
import {
  BANKFEED_NOTIFY_ALERTS,
  FULFILLMENT_NOTIFY_ALERTS,
  ROWLESS_WORKER_ALERTS,
  WORKER_ALERT_REF_RULES,
  alertRef,
  cardLimitAlertRef,
  notifyJobSchema,
  priceAlertRef,
  rewardEffectsOf,
  workerRefMatch,
  type NotifyJob,
  type OwnerAlertKind,
} from './index';

// P11-S6 audit L-1 (round 3): every worker job's refId has its producer's exact shape, and the
// api learns the subject row from it. Synthetic cuid2-shaped ids only.
const ORDER = 'ordera1b2c3d4e5f6g7h8i9';
const TRANSFER = 'transfera1b2c3d4e5f6g7h8';
const CARD = 'carda1b2c3d4e5f6g7h8i9j0';
const OTHER = 'othera1b2c3d4e5f6g7h8i9j';

const alert = (name: OwnerAlertKind, refId: string): NotifyJob => ({
  kind: 'OWNER_ALERT',
  alert: name,
  refId,
});
const subjectOf = (job: NotifyJob) => workerRefMatch(job)?.subject ?? null;

describe('worker refId rules', () => {
  it('has a rule for exactly the alerts the worker roles queue', () => {
    expect(Object.keys(WORKER_ALERT_REF_RULES).sort()).toEqual(
      [...FULFILLMENT_NOTIFY_ALERTS, ...BANKFEED_NOTIFY_ALERTS].sort(),
    );
  });

  it.each<[OwnerAlertKind, string, string, string]>([
    ['needsReview', ORDER, 'order', ORDER],
    ['needsReview', `${ORDER}_lock_493000`, 'order', ORDER],
    ['needsReview', `${ORDER}_abandoned_20500`, 'order', ORDER],
    ['needsReview', `${ORDER}_abandoned`, 'order', ORDER],
    ['needsReview', `${ORDER}_${TRANSFER}`, 'order', ORDER],
    ['held', `${ORDER}_${OTHER}`, 'order', ORDER],
    ['reviewResolved', `${ORDER}_${OTHER}`, 'order', ORDER],
    ['reconcileGuardRefused', `${ORDER}_heldlate_20500`, 'order', ORDER],
    ['tonSeqnoUnmatched', `${TRANSFER}_foreign`, 'tonTransfer', TRANSFER],
    ['tonConsumedUnmatched', `${TRANSFER}_cu_493000`, 'tonTransfer', TRANSFER],
    ['tonWalletBlocked', `${TRANSFER}_wb_2`, 'tonTransfer', TRANSFER],
    ['tonLateConfirmed', `${TRANSFER}_${OTHER}`, 'tonTransfer', TRANSFER],
    ['adminAction', OTHER, 'auditLog', OTHER],
    ['noMatch', OTHER, 'paymentReview', OTHER],
    ['cardLimit', OTHER, 'paymentReview', OTHER],
    ['edited', OTHER, 'bankMessage', OTHER],
    ['cardVerified', CARD, 'topupCard', CARD],
    ['lateOverLimit', OTHER, 'payment', OTHER],
  ])('%s %s: subject %s', (name, refId, table, id) => {
    expect(subjectOf(alert(name, refId))).toEqual({ table, id });
  });

  it('reads the card of the limit and silence refs the producers build', () => {
    const limits = {
      cardId: CARD,
      receiveLimitTiyin: 2_000_000_000n,
      monthlyLimitTiyin: 10n ** 11n,
    };
    for (const name of ['cardFull', 'cardNearLimit'] as const) {
      const job = alert(name, cardLimitAlertRef(name, limits));
      expect(subjectOf(job)).toEqual({ table: 'topupCard', id: CARD });
    }
    const silent = alertRef.cardSilent(CARD, new Date('2030-01-01T00:00:00Z'));
    expect(subjectOf(alert('cardSilent', silent))).toEqual({ table: 'topupCard', id: CARD });
  });

  it('accepts the row-less refs the producers build, with no subject', () => {
    const at = new Date('2030-01-01T09:00:00Z');
    const jobs: NotifyJob[] = [
      alert('foreignChat', alertRef.foreignChat('HUMO_BOT', at)),
      alert('listenerDown', alertRef.listenerDown(at, at)),
      alert('listenerStopped', alertRef.listenerStopped('ACCOUNT_UNBOUND', at)),
      alert('bankChatAnomaly', alertRef.bankChatAnomaly('UZCARD_BOT', 'NOT_BOT', at)),
      alert('accountBound', alertRef.accountBound(at)),
      alert('newAuthorization', '18446744073709551615'),
      alert('reconcileFailed', '20300101'),
      alert('fragmentSessionDead', `${OTHER}_1893488400000`),
      alert('fragmentAdapterDown', 'SHAPE_21915'),
      alert('fragmentAdapterDown', 'PAYEE_21915'),
      alert('fragmentAdapterDown', 'CONFIG_21915'),
      // K1/K2: the live price sources (priceAlertRef: scope, cause, hour).
      alert('priceSourceRefused', priceAlertRef('TONUSDT', 'DIVERGENCE', at.getTime())),
      alert('priceSourceRefused', priceAlertRef('COST', 'NOFX', at.getTime())),
    ];
    // Phase 10 S3: the settings alert of the delivery rewards, as rewardEffectsOf builds it.
    const rewards = rewardEffectsOf({
      orderId: ORDER,
      buyerId: OTHER,
      referrerId: null,
      referralTiyin: 0n,
      cashbackCoins: 0n,
      skipReason: 'SETTINGS_INVALID',
      decidedAt: at,
    }).notifyJobs;
    expect(rewards).toEqual([alert('rewardsSettingsInvalid', '20300101')]);
    jobs.push(...rewards);
    for (const job of jobs) expect(workerRefMatch(job)?.subject).toBeNull();
    // Round 4: the hour of the bank-feed refs is read back (checked against the api's clock).
    expect(workerRefMatch(jobs[0] ?? alert('accountBound', '0'))?.period?.index).toBe(
      Math.floor(at.getTime() / 3_600_000),
    );
  });

  it.each<[OwnerAlertKind, string]>([
    ['needsReview', 'short'],
    ['needsReview', `${ORDER}_whatever`],
    ['needsReview', ORDER.toUpperCase()],
    ['held', ORDER],
    ['reconcileGuardRefused', `${ORDER}_lock_1`],
    ['tonBounced', `${TRANSFER}_foreign`],
    ['adminAction', `${OTHER}_x`],
    ['noMatch', 'Robert_drop_tables'],
    ['cardNearLimit', `${CARD}_zz_1`],
    ['foreignChat', 'EVIL_BOT_1'],
    ['listenerStopped', 'HACKED_1'],
    ['reconcileOk', '2030010'],
    ['rewardsSettingsInvalid', ORDER],
    ['newAuthorization', '-1'],
    ['fragmentAdapterDown', 'LOOKUP_21915'],
    ['fragmentAdapterDown', 'SHAPE'],
    ['fragmentAdapterDown', `${ORDER}_21915`],
    ['priceSourceRefused', 'TONUSDT_OTHER_1'],
    ['priceSourceRefused', 'TON_USDT_JUMP_1'],
    ['priceSourceRefused', `${ORDER}_JUMP_1`],
  ])('refuses %s with refId %s', (name, refId) => {
    expect(workerRefMatch(alert(name, refId))).toBeNull();
  });

  it('refuses a kind no worker queues, and checks customer notices by row', () => {
    expect(workerRefMatch(alert('workerDown', '1893488400000'))).toBeNull();
    expect(subjectOf({ kind: 'TOPUP_CREDITED', refId: OTHER })).toEqual({
      table: 'payment',
      id: OTHER,
    });
    expect(subjectOf({ kind: 'ORDER_DELIVERED', refId: ORDER })).toEqual({
      table: 'order',
      id: ORDER,
    });
    expect(workerRefMatch({ kind: 'ORDER_REVIEW', refId: `${ORDER}_x` })).toBeNull();
    // Phase 10: the inviter's bonus notice is about the delivered order; a redemption is no row
    // a worker may name (only the api queues BONUS_REDEEMED).
    expect(subjectOf({ kind: 'REFERRAL_BONUS', refId: ORDER })).toEqual({
      table: 'order',
      id: ORDER,
    });
    expect(workerRefMatch({ kind: 'REFERRAL_BONUS', refId: `${ORDER}_x` })).toBeNull();
    expect(subjectOf({ kind: 'BONUS_REDEEMED', refId: OTHER })).toBeNull();
  });

  it('every accepted refId still fits the notify schema', () => {
    const job = alert('reconcileGuardRefused', `${ORDER}_heldlive_20500`);
    expect(notifyJobSchema.safeParse(job).success).toBe(true);
  });

  it('lists the row-less alerts (a residual risk: only their shape is checked)', () => {
    expect([...ROWLESS_WORKER_ALERTS].sort()).toEqual(
      [
        'accountBound',
        'authorizationsBaseline',
        'bankChatAnomaly',
        'foreignChat',
        'fragmentAdapterDown',
        'fragmentSessionDead',
        'fragmentSessionRestored',
        'listenerDown',
        'listenerStopped',
        'newAuthorization',
        'priceSourceRefused',
        'reconcileFailed',
        'reconcileMismatch',
        'reconcileOk',
        'rewardsSettingsInvalid',
      ].sort(),
    );
  });
});
