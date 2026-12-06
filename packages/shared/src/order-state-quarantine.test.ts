import { describe, expect, it } from 'vitest';
import { assertTransition, canTransition, nextStatuses, ORDER_STATUSES } from './order-state';

// The restore quarantine's edges (owner decision 2026-12-04), split out of order-state.test.ts
// (which keeps them in its full LEGAL table): only `restore_quarantine` parks a live order in review,
// and it never takes any other edge.

const PAIRS = ORDER_STATUSES.flatMap((from) => ORDER_STATUSES.map((to) => [from, to] as const));

describe('order state machine: the restore quarantine', () => {
  it('restore_quarantine only parks PAID / QUEUED / HELD / PROCESSING in NEEDS_REVIEW', () => {
    const edges = PAIRS.filter(([from, to]) => canTransition(from, to, 'restore_quarantine'));
    expect(edges).toEqual([
      ['PAID', 'NEEDS_REVIEW'],
      ['QUEUED', 'NEEDS_REVIEW'],
      ['PROCESSING', 'NEEDS_REVIEW'],
      ['HELD', 'NEEDS_REVIEW'],
    ]);
    // Neither the processor nor an operator of the admin panel may park a healthy order.
    for (const from of ['PAID', 'QUEUED', 'HELD'] as const) {
      for (const actor of ['system', 'admin', 'reconciler'] as const) {
        expect(() => assertTransition(from, 'NEEDS_REVIEW', actor)).toThrow(
          expect.objectContaining({ reason: 'ACTOR_NOT_ALLOWED' }),
        );
      }
    }
    // It never resolves a review, refunds, cancels or delivers.
    for (const to of ORDER_STATUSES.filter((s) => s !== 'NEEDS_REVIEW')) {
      for (const from of ORDER_STATUSES) {
        expect(canTransition(from, to, 'restore_quarantine'), `${from}->${to}`).toBe(false);
      }
    }
    expect(canTransition('PROCESSING', 'NEEDS_REVIEW', 'admin')).toBe(false);
  });

  it('lists NEEDS_REVIEW as its only next status, and nothing from a final or review status', () => {
    for (const from of ['PAID', 'QUEUED', 'HELD', 'PROCESSING'] as const) {
      expect(nextStatuses(from, 'restore_quarantine')).toEqual(['NEEDS_REVIEW']);
    }
    for (const from of ['NEEDS_REVIEW', 'DELIVERED', 'FAILED', 'CANCELLED', 'REFUNDED'] as const) {
      expect(nextStatuses(from, 'restore_quarantine')).toEqual([]);
    }
  });
});
