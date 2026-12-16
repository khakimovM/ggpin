import type { SupplierStatusProof } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import { ReviewProofError } from './errors.js';
import type { PayoutAttempt, PayoutState, PayoutTransfer } from './payout-state.js';
import { bindSupplierStatus } from './supplier-proof-binding.js';

// D-108 (4): a supplier's final status is a proof only about the one attempt whose stored supplier
// order id it names. This binding is what stands between a wrong answer and a refund.

const CREATED = new Date('2026-12-15T10:00:00.000Z');
const ASKED = '2026-12-15T10:05:00.000Z';
const NOW = new Date('2026-12-15T10:05:01.000Z');

const attempt = (over: Partial<PayoutAttempt> = {}): PayoutAttempt =>
  ({
    id: 'att-1',
    status: 'SENT',
    adapter: 'BUYPIN',
    supplierOrderId: 'ORD-1',
    createdAt: CREATED,
    ...over,
  }) as PayoutAttempt;
const state = (
  attempts: readonly PayoutAttempt[],
  transfers: readonly Partial<PayoutTransfer>[] = [],
) => ({ attempts, transfers }) as unknown as PayoutState;
const proof = (over: Partial<SupplierStatusProof> = {}): SupplierStatusProof => ({
  kind: 'SUPPLIER_STATUS',
  adapter: 'BUYPIN',
  supplierOrderId: 'ORD-1',
  status: 'FAILED',
  observedAt: ASKED,
  reason: 'final status',
  ...over,
});

function problemOf(
  attempts: readonly PayoutAttempt[],
  over: Partial<SupplierStatusProof> = {},
  transfers: readonly Partial<PayoutTransfer>[] = [],
): string {
  try {
    bindSupplierStatus('order1', proof(over), state(attempts, transfers), NOW);
  } catch (error) {
    if (error instanceof ReviewProofError) return error.problem;
    throw error;
  }
  return 'BOUND';
}

describe('bindSupplierStatus', () => {
  it.each(['SENDING', 'SENT', 'UNKNOWN'] as const)(
    'binds to the %s attempt that stores this id',
    (status) => {
      const own = attempt({ status });
      expect(bindSupplierStatus('order1', proof(), state([own]), NOW)).toBe(own);
    },
  );

  it('an earlier FAILED attempt and an EXPIRED transfer do not stand in the way', () => {
    const closed = attempt({ id: 'att-0', status: 'FAILED', supplierOrderId: null });
    expect(problemOf([closed, attempt()], {}, [{ status: 'EXPIRED', late: false }])).toBe('BOUND');
  });

  it.each<[string, Partial<PayoutAttempt>, Partial<SupplierStatusProof>]>([
    ['an attempt without an id', { supplierOrderId: null }, {}],
    ['another id', {}, { supplierOrderId: 'ORD-2' }],
    ['another supplier', {}, { adapter: 'OTHER' }],
    ['an attempt already FAILED', { status: 'FAILED' }, {}],
    ['an attempt already CONFIRMED', { status: 'CONFIRMED' }, {}],
    ['asked before the attempt', {}, { observedAt: '2026-12-15T09:59:59.999Z' }],
    ['asked in the future', {}, { observedAt: '2026-12-15T10:05:01.001Z' }],
    ['an unreadable time', {}, { observedAt: 'yesterday' }],
  ])('%s: MISMATCH', (_name, own, over) => {
    expect(problemOf([attempt(own)], over)).toBe('MISMATCH');
  });

  it('another attempt or transfer that may have paid: LIVE_PAYOUT', () => {
    for (const status of ['SENDING', 'UNKNOWN', 'CONFIRMED'] as const) {
      const other = attempt({ id: 'att-2', status, supplierOrderId: null });
      expect(problemOf([attempt(), other])).toBe('LIVE_PAYOUT');
    }
    expect(problemOf([attempt()], {}, [{ status: 'BROADCAST', late: false }])).toBe('LIVE_PAYOUT');
    expect(problemOf([attempt()], {}, [{ status: 'EXPIRED', late: true }])).toBe('LIVE_PAYOUT');
  });
});
