import { describe, expect, it } from 'vitest';
import { notifyJobId, notifyJobSchema, type NotifyJob } from '../notify';
import { effectsOf } from './order-effects-plan';

// Synthetic ids only.
const ORDER = 'cmorder1abc';
const AUDIT = 'cmaudit1abc';
const USER = 'cmuser1abc';

const ids = (jobs: readonly NotifyJob[]): string[] =>
  jobs.map((job) => notifyJobId(notifyJobSchema.parse(job)));

describe('effectsOf: admin cancel and refund of an order (S10h)', () => {
  const facts = { orderId: ORDER, auditId: AUDIT, userId: USER, byOperator: true } as const;

  it('CANCELLED: the customer is told, the wallet cache goes, the owner gets adminAction', () => {
    const plan = effectsOf({ kind: 'CANCELLED', ...facts });
    expect(plan.notifyJobs).toEqual([
      { kind: 'ORDER_CANCELLED', refId: ORDER },
      { kind: 'OWNER_ALERT', alert: 'adminAction', refId: AUDIT },
    ]);
    expect(plan.invalidateWalletOf).toBe(USER);
    expect(plan.requeueOrderId).toBeNull();
    expect(ids(plan.notifyJobs)[0]).toBe(`order-${ORDER}-cancelled`);
  });

  it('FAIL_REFUNDED: the automatic "did not work out" text (ORDER_REFUNDED), not "cancelled"', () => {
    const plan = effectsOf({ kind: 'FAIL_REFUNDED', ...facts });
    expect(plan.notifyJobs[0]).toEqual({ kind: 'ORDER_REFUNDED', refId: ORDER });
    expect(ids(plan.notifyJobs)[0]).toBe(`order-${ORDER}-refunded`);
    expect(plan.invalidateWalletOf).toBe(USER);
  });

  it('DELIVERED_REFUNDED: its own message, ids unchanged on a replay', () => {
    const plan = effectsOf({ kind: 'DELIVERED_REFUNDED', ...facts });
    expect(plan.notifyJobs[0]).toEqual({ kind: 'ORDER_REFUNDED_AFTER_DELIVERY', refId: ORDER });
    expect(plan.invalidateWalletOf).toBe(USER);
    expect(ids(effectsOf({ kind: 'DELIVERED_REFUNDED', ...facts }).notifyJobs)).toEqual(
      ids(plan.notifyJobs),
    );
  });

  it('PARTIAL_REFUNDED: one message per audit row', () => {
    const plan = effectsOf({ kind: 'PARTIAL_REFUNDED', ...facts });
    expect(plan.notifyJobs[0]).toEqual({
      kind: 'ORDER_PARTIAL_REFUND',
      refId: `${ORDER}_${AUDIT}`,
    });
    expect(ids(plan.notifyJobs)[0]).toBe(`order-${ORDER}_${AUDIT}-partial-refund`);
    const second = effectsOf({ kind: 'PARTIAL_REFUNDED', ...facts, auditId: 'cmaudit2abc' });
    expect(ids(second.notifyJobs)[0]).not.toBe(ids(plan.notifyJobs)[0]);
  });

  it('nobody is alerted as an operator when the system acted', () => {
    const plan = effectsOf({ kind: 'CANCELLED', ...facts, byOperator: false });
    expect(plan.notifyJobs).toHaveLength(1);
  });
});
