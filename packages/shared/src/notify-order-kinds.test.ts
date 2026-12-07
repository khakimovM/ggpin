import { describe, expect, it } from 'vitest';
import { NOTIFY_KINDS, notifyJobId, notifyJobSchema, parsePartialRefundRef } from './notify';

describe('refund and cancel notifications (phase 9 S10h)', () => {
  it('ORDER_CANCELLED and ORDER_REFUNDED_AFTER_DELIVERY take the order id, with their own job ids', () => {
    const id = 'cm0order1';
    const cancelled = { kind: 'ORDER_CANCELLED', refId: id } as const;
    const after = { kind: 'ORDER_REFUNDED_AFTER_DELIVERY', refId: id } as const;
    for (const job of [cancelled, after]) {
      expect(NOTIFY_KINDS).toContain(job.kind);
      expect(notifyJobSchema.safeParse(job).success).toBe(true);
    }
    expect(notifyJobId(cancelled)).toBe('order-cm0order1-cancelled');
    expect(notifyJobId(after)).toBe('order-cm0order1-refunded-after-delivery');
    // Never the id of the automatic "did not work out" refund of the same order.
    expect(notifyJobId({ kind: 'ORDER_REFUNDED', refId: id })).toBe('order-cm0order1-refunded');
  });

  it('ORDER_PARTIAL_REFUND is one job per audit row: order-<orderId>_<auditId>-partial-refund', () => {
    const job = { kind: 'ORDER_PARTIAL_REFUND', refId: 'cm0order1_cm0audit1' } as const;
    expect(notifyJobSchema.parse(job)).toEqual(job);
    expect(notifyJobId(job)).toBe('order-cm0order1_cm0audit1-partial-refund');
    // Stable: the same audit row always gives the same id; another audit row, another message.
    expect(notifyJobId({ ...job })).toBe(notifyJobId(job));
    expect(notifyJobId({ ...job, refId: 'cm0order1_cm0audit2' })).not.toBe(notifyJobId(job));
  });

  it('a partial-refund ref must be <orderId>_<auditId>, ids only', () => {
    for (const refId of ['cm0order1', 'a_b_c', '_b', 'a_', 'a-b_c']) {
      expect(notifyJobSchema.safeParse({ kind: 'ORDER_PARTIAL_REFUND', refId }).success).toBe(
        false,
      );
    }
    const extra = { kind: 'ORDER_PARTIAL_REFUND', refId: 'o_a', amountTiyin: '1' };
    expect(notifyJobSchema.safeParse(extra).success).toBe(false);
    expect(parsePartialRefundRef('o1_a1')).toEqual({ orderId: 'o1', auditId: 'a1' });
    expect(parsePartialRefundRef('o1')).toBeNull();
  });
});
