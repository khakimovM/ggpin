import { describe, expect, it } from 'vitest';
import {
  WORKER_NOTICE_MAX_AGE_MS,
  WORKER_ROW_CLOCK_SKEW_MS,
  workerNoticeOk,
  workerNoticeVerdict,
  type WorkerOrderFacts,
  type WorkerPaymentFacts,
} from './index';

// P11-S6 audit L-2 (round 3): a worker-queued customer notice is rendered only from a fresh row of
// the right kind. Synthetic ids.
const NOW = Date.parse('2030-01-01T09:00:00.000Z');
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW - ms);

const payment = (over: Partial<WorkerPaymentFacts> = {}): WorkerPaymentFacts => ({
  provider: 'P2P_CARD',
  confirmedAt: ago(HOUR),
  ...over,
});
const order = (over: Partial<WorkerOrderFacts> = {}): WorkerOrderFacts => ({
  status: 'DELIVERED',
  deliveredAt: ago(HOUR),
  updatedAt: ago(HOUR),
  refundedAt: null,
  ...over,
});
const topup = { kind: 'TOPUP_CREDITED', refId: 'p1' } as const;
const late = { kind: 'TOPUP_LATE_CREDITED', refId: 'p1' } as const;

describe('worker-queued top-up notices', () => {
  it('render a P2P_CARD payment confirmed within 48 h', () => {
    expect(workerNoticeOk(topup, payment(), NOW)).toBe(true);
    expect(workerNoticeOk(late, payment(), NOW)).toBe(true);
    expect(
      workerNoticeOk(topup, payment({ confirmedAt: ago(WORKER_NOTICE_MAX_AGE_MS) }), NOW),
    ).toBe(true);
  });

  it('refuse another provider, an old or unconfirmed payment, a missing row', () => {
    expect(workerNoticeOk(topup, payment({ provider: 'CLICK' }), NOW)).toBe(false);
    const old = payment({ confirmedAt: ago(WORKER_NOTICE_MAX_AGE_MS + 1) });
    expect(workerNoticeOk(topup, old, NOW)).toBe(false);
    expect(workerNoticeOk(topup, payment({ confirmedAt: null }), NOW)).toBe(false);
    const future = payment({ confirmedAt: ago(-WORKER_ROW_CLOCK_SKEW_MS - 1) });
    expect(workerNoticeOk(topup, future, NOW)).toBe(false);
    expect(workerNoticeOk(topup, null, NOW)).toBe(false);
    expect(workerNoticeOk(topup, order(), NOW)).toBe(false);
  });
});

describe('worker-queued order notices', () => {
  const delivered = { kind: 'ORDER_DELIVERED', refId: 'o1' } as const;
  const refunded = { kind: 'ORDER_REFUNDED', refId: 'o1' } as const;
  const review = { kind: 'ORDER_REVIEW', refId: 'o1' } as const;

  it('delivered: within 48 h of deliveredAt', () => {
    expect(workerNoticeOk(delivered, order(), NOW)).toBe(true);
    const old = order({ deliveredAt: ago(WORKER_NOTICE_MAX_AGE_MS + 1) });
    expect(workerNoticeOk(delivered, old, NOW)).toBe(false);
    expect(workerNoticeOk(delivered, order({ deliveredAt: null }), NOW)).toBe(false);
  });

  it('referral bonus (phase 10): as delivered, within 48 h of deliveredAt', () => {
    const bonus = { kind: 'REFERRAL_BONUS', refId: 'o1' } as const;
    expect(workerNoticeVerdict(bonus, order(), NOW)).toBe('ok');
    const old = order({ deliveredAt: ago(WORKER_NOTICE_MAX_AGE_MS + 1) });
    expect(workerNoticeVerdict(bonus, old, NOW)).toBe('stale');
    const never = order({ status: 'PROCESSING', deliveredAt: null });
    expect(workerNoticeVerdict(bonus, never, NOW)).toBe('refused');
    expect(workerNoticeVerdict(bonus, payment(), NOW)).toBe('refused');
  });

  it('refunded: within 48 h of its REFUND ledger entry', () => {
    const fresh = order({ status: 'REFUNDED', refundedAt: ago(HOUR) });
    expect(workerNoticeOk(refunded, fresh, NOW)).toBe(true);
    const old = order({ status: 'REFUNDED', refundedAt: ago(WORKER_NOTICE_MAX_AGE_MS + 1) });
    expect(workerNoticeVerdict(refunded, old, NOW)).toBe('stale');
    expect(workerNoticeVerdict(refunded, order({ status: 'REFUNDED' }), NOW)).toBe('refused');
  });

  // SA L-6 (round 4): a worker role can bump an old refunded order's updatedAt; the append-only
  // REFUND entry still dates the refund, so an old refund is not made to look fresh.
  it('refunded: a fresh updatedAt over an old REFUND entry is stale', () => {
    const bumped = order({
      status: 'REFUNDED',
      updatedAt: ago(1_000),
      refundedAt: ago(WORKER_NOTICE_MAX_AGE_MS + HOUR),
    });
    expect(workerNoticeOk(refunded, bumped, NOW)).toBe(false);
  });

  it.each(['NEEDS_REVIEW', 'HELD'] as const)('review: renders while %s', (status) => {
    expect(workerNoticeOk(review, order({ status }), NOW)).toBe(true);
  });

  it.each(['DELIVERED', 'REFUNDED', 'QUEUED', 'PAID'] as const)(
    'review: refuses while %s',
    (status) => {
      expect(workerNoticeOk(review, order({ status }), NOW)).toBe(false);
    },
  );

  // CR #3 (round 4): too old or already out of review is a benign drop (stale); another kind of
  // row, a missing event or ACCEPTED is a refusal.
  it('stale versus refused', () => {
    expect(
      workerNoticeVerdict(
        delivered,
        order({ deliveredAt: ago(WORKER_NOTICE_MAX_AGE_MS + 1) }),
        NOW,
      ),
    ).toBe('stale');
    expect(workerNoticeVerdict(review, order({ status: 'DELIVERED' }), NOW)).toBe('stale');
    expect(workerNoticeVerdict(delivered, order({ deliveredAt: null }), NOW)).toBe('refused');
    expect(workerNoticeVerdict(topup, payment({ provider: 'CLICK' }), NOW)).toBe('refused');
    expect(workerNoticeVerdict(topup, null, NOW)).toBe('refused');
    expect(workerNoticeVerdict({ kind: 'ORDER_ACCEPTED', refId: 'o1' }, order(), NOW)).toBe(
      'refused',
    );
    expect(workerNoticeVerdict(delivered, order(), NOW)).toBe('ok');
  });

  // SA L-3 (round 5): a row dated beyond the clock skew in the future is refused, not stale.
  it('a future date is refused; within the skew it is fine', () => {
    const ahead = (ms: number) => order({ deliveredAt: ago(-ms) });
    expect(workerNoticeVerdict(delivered, ahead(WORKER_ROW_CLOCK_SKEW_MS), NOW)).toBe('ok');
    expect(workerNoticeVerdict(delivered, ahead(WORKER_ROW_CLOCK_SKEW_MS + 1), NOW)).toBe(
      'refused',
    );
    const topupAhead = payment({ confirmedAt: ago(-24 * HOUR) });
    expect(workerNoticeVerdict(topup, topupAhead, NOW)).toBe('refused');
    const refundAhead = order({ status: 'REFUNDED', refundedAt: ago(-HOUR) });
    expect(workerNoticeVerdict(refunded, refundAhead, NOW)).toBe('refused');
  });

  it('review: refuses an old one, and nothing is ever ACCEPTED from a worker', () => {
    const old = order({ status: 'HELD', updatedAt: ago(WORKER_NOTICE_MAX_AGE_MS + 1) });
    expect(workerNoticeOk(review, old, NOW)).toBe(false);
    expect(workerNoticeOk({ kind: 'ORDER_ACCEPTED', refId: 'o1' }, order(), NOW)).toBe(false);
    for (const kind of ['ORDER_CANCELLED', 'ORDER_REFUNDED_AFTER_DELIVERY'] as const) {
      expect(workerNoticeVerdict({ kind, refId: 'o1' }, order(), NOW)).toBe('refused');
    }
    const partial = { kind: 'ORDER_PARTIAL_REFUND', refId: 'o1_a1' } as const;
    expect(workerNoticeVerdict(partial, order(), NOW)).toBe('refused');
    const redeemed = { kind: 'BONUS_REDEEMED', refId: 'r1' } as const;
    expect(workerNoticeVerdict(redeemed, order(), NOW)).toBe('refused');
    expect(workerNoticeOk(delivered, payment(), NOW)).toBe(false);
  });
});
