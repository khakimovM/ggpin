// The customer's notice of an admin refund (split from order-effects-plan.ts, phase 9 S10h).
import type { NotifyJob } from '../notify';

/** The customer's notice: once per order and event, a partial refund once per audit row. */
const REFUND_NOTICE = {
  CANCELLED: (id: string): NotifyJob => ({ kind: 'ORDER_CANCELLED', refId: id }),
  FAIL_REFUNDED: (id: string): NotifyJob => ({ kind: 'ORDER_REFUNDED', refId: id }),
  DELIVERED_REFUNDED: (id: string): NotifyJob => ({
    kind: 'ORDER_REFUNDED_AFTER_DELIVERY',
    refId: id,
  }),
} as const;

export function refundNotice(facts: {
  readonly kind: keyof typeof REFUND_NOTICE | 'PARTIAL_REFUNDED';
  readonly orderId: string;
  readonly auditId: string;
}): NotifyJob {
  return facts.kind === 'PARTIAL_REFUNDED'
    ? { kind: 'ORDER_PARTIAL_REFUND', refId: `${facts.orderId}_${facts.auditId}` }
    : REFUND_NOTICE[facts.kind](facts.orderId);
}
