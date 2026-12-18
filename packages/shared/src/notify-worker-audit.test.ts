import { describe, expect, it } from 'vitest';
import {
  AUDIT_EFFECTS_WINDOW_MS,
  ORDER_EFFECTS_ACTIONS,
  WORKER_AUDITED_ALERTS,
  WORKER_AUDIT_MAX_AGE_MS,
  WORKER_ROW_CLOCK_SKEW_MS,
  workerAlertAuditId,
  workerAlertAuditOk,
  type WorkerAlertAudit,
} from './index';

// P11-S6 audit L-2: a worker-queued adminAction / reviewResolved is rendered only from a row that
// really is one the worker may speak about. Synthetic ids only.
const NOW = Date.parse('2030-01-01T09:00:00.000Z');
const ORDER = 'cmorderaudit1';
const AUDIT = 'cmauditaudit1';

const adminRow = (over: Partial<WorkerAlertAudit> = {}): WorkerAlertAudit => ({
  id: AUDIT,
  action: ORDER_EFFECTS_ACTIONS.retry,
  targetType: 'Order',
  targetId: ORDER,
  actorType: 'CLI',
  createdAt: new Date(NOW - 60_000),
  ...over,
});

const reviewRow = (over: Partial<WorkerAlertAudit> = {}): WorkerAlertAudit => ({
  ...adminRow(),
  action: ORDER_EFFECTS_ACTIONS.reviewResolve,
  ...over,
});

const admin = (row: WorkerAlertAudit | null, refId = AUDIT) =>
  workerAlertAuditOk('adminAction', refId, row, NOW);
const review = (row: WorkerAlertAudit | null, refId = `${ORDER}_${AUDIT}`) =>
  workerAlertAuditOk('reviewResolved', refId, row, NOW);

describe('workerAlertAuditId', () => {
  it('adminAction names its refId, reviewResolved the part after the order id', () => {
    expect(workerAlertAuditId('adminAction', AUDIT)).toBe(AUDIT);
    expect(workerAlertAuditId('reviewResolved', `${ORDER}_${AUDIT}`)).toBe(AUDIT);
    expect(workerAlertAuditId('reviewResolved', ORDER)).toBeNull();
    expect(workerAlertAuditId('needsReview', ORDER)).toBeNull();
  });

  it('checks exactly the two alerts', () => {
    expect([...WORKER_AUDITED_ALERTS].sort()).toEqual(['adminAction', 'reviewResolved']);
  });
});

describe('worker-queued adminAction', () => {
  it.each(['CLI', 'ADMIN'])('renders an operator row (%s) of every replayed action', (actor) => {
    const pairs = [
      [ORDER_EFFECTS_ACTIONS.reviewResolve, 'Order'],
      [ORDER_EFFECTS_ACTIONS.retry, 'Order'],
      [ORDER_EFFECTS_ACTIONS.fxSet, 'FxRate'],
      [ORDER_EFFECTS_ACTIONS.fxJumpLimit, 'FxJumpLimit'],
      [ORDER_EFFECTS_ACTIONS.tonTxHint, 'TonTransfer'],
    ] as const;
    for (const [action, targetType] of pairs) {
      expect(admin(adminRow({ actorType: actor, action, targetType }))).toBe(true);
    }
  });

  it('refuses a row the system wrote (the reconciler never raises adminAction)', () => {
    expect(admin(adminRow({ actorType: 'SYSTEM' }))).toBe(false);
  });

  it('refuses an action without replayed effects, or on a foreign target type', () => {
    expect(admin(adminRow({ action: 'CARD_PAUSE', targetType: 'TopupCard' }))).toBe(false);
    expect(admin(adminRow({ action: 'WALLET_ADJUST' }))).toBe(false);
    expect(admin(adminRow({ action: ORDER_EFFECTS_ACTIONS.fxSet, targetType: 'Order' }))).toBe(
      false,
    );
  });

  it('allows a day of slack past the sweep window, refuses older and the far future', () => {
    const at = (ms: number) => adminRow({ createdAt: new Date(ms) });
    expect(WORKER_AUDIT_MAX_AGE_MS).toBe(AUDIT_EFFECTS_WINDOW_MS + 24 * 3_600_000);
    expect(admin(at(NOW - AUDIT_EFFECTS_WINDOW_MS - 1))).toBe(true);
    expect(admin(at(NOW - WORKER_AUDIT_MAX_AGE_MS))).toBe(true);
    expect(admin(at(NOW - WORKER_AUDIT_MAX_AGE_MS - 1))).toBe(false);
    expect(admin(at(NOW))).toBe(true);
    expect(admin(at(NOW + WORKER_ROW_CLOCK_SKEW_MS))).toBe(true);
    expect(admin(at(NOW + WORKER_ROW_CLOCK_SKEW_MS + 1))).toBe(false);
  });

  it('refuses when there is no row, or the row is not the one named', () => {
    expect(admin(null)).toBe(false);
    expect(admin(adminRow({ id: 'cmotheraudit1' }))).toBe(false);
  });
});

describe('worker-queued reviewResolved', () => {
  it("renders the order's own ORDER_REVIEW_RESOLVE row, the reconciler's included", () => {
    expect(review(reviewRow())).toBe(true);
    expect(review(reviewRow({ actorType: 'SYSTEM' }))).toBe(true);
  });

  it("refuses another order's row, another action or target type, a missing row", () => {
    expect(review(reviewRow({ targetId: 'cmotherorder1' }))).toBe(false);
    expect(review(reviewRow({ action: ORDER_EFFECTS_ACTIONS.retry }))).toBe(false);
    expect(review(reviewRow({ targetType: 'FxRate' }))).toBe(false);
    expect(review(null)).toBe(false);
  });

  it('refuses a refId whose audit part is not the row, or has no audit part', () => {
    expect(review(reviewRow(), `${ORDER}_cmotheraudit1`)).toBe(false);
    expect(review(reviewRow(), ORDER)).toBe(false);
  });
});

describe('any other alert', () => {
  it('is never approved here', () => {
    expect(workerAlertAuditOk('needsReview', AUDIT, adminRow(), NOW)).toBe(false);
  });
});
