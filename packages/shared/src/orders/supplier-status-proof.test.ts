import { describe, expect, it } from 'vitest';
import { NeedsReviewProofSchema, proofJustifies, type NeedsReviewProof } from './review-proof';
import {
  SUPPLIER_FINAL_STATUSES,
  SUPPLIER_ORDER_ID_MAX,
  SupplierOrderIdSchema,
  isSupplierNotDelivered,
} from './supplier-status-proof';

const proof = {
  kind: 'SUPPLIER_STATUS',
  adapter: 'SIM_GAMES',
  supplierOrderId: 'ORD-1',
  status: 'FAILED',
  observedAt: '2026-12-15T10:06:00.000Z',
  reason: 'the supplier reported the order as failed',
} as const;
const parse = (value: unknown) => NeedsReviewProofSchema.safeParse(value);

describe('SUPPLIER_STATUS (D-108 (4))', () => {
  it('only a final "not delivered" refunds, only "completed" delivers', () => {
    const decided = SUPPLIER_FINAL_STATUSES.map((status) => {
      const parsed: NeedsReviewProof = NeedsReviewProofSchema.parse({ ...proof, status });
      return [status, proofJustifies(parsed, 'FAILED'), proofJustifies(parsed, 'DELIVERED')];
    });
    expect(decided).toEqual([
      ['COMPLETED', false, true],
      ['FAILED', true, false],
      ['REFUNDED', true, false],
    ]);
    expect(SUPPLIER_FINAL_STATUSES.filter(isSupplierNotDelivered)).toEqual(['FAILED', 'REFUNDED']);
  });

  it.each([
    ['no supplier order id', { supplierOrderId: undefined }],
    ['a null supplier order id', { supplierOrderId: null }],
    ['an empty supplier order id', { supplierOrderId: '' }],
    ['a status that is not final', { status: 'PROCESSING' }],
    ['the supplier’s own spelling', { status: 'failed' }],
    ['no adapter', { adapter: '' }],
    ['no time', { observedAt: undefined }],
    ['a time without a zone', { observedAt: '2026-12-15 10:06' }],
    ['an extra key', { evidence: 'x' }],
  ])('%s is no proof', (_, change) => {
    expect(parse(proof).success).toBe(true);
    expect(parse({ ...proof, ...change }).success).toBe(false);
  });

  it('an id is 1..128 visible characters, compared as text', () => {
    expect(SupplierOrderIdSchema.parse('0012')).toBe('0012');
    expect(SupplierOrderIdSchema.safeParse('a'.repeat(SUPPLIER_ORDER_ID_MAX)).success).toBe(true);
    for (const id of ['', 'a'.repeat(SUPPLIER_ORDER_ID_MAX + 1), 'a b', ' a', 'a\n', 'a\u200b']) {
      expect(SupplierOrderIdSchema.safeParse(id).success).toBe(false);
    }
  });
});
