import { supplierCheckOf, type SupplierCheckedAttempt } from '../supplier-check';

// D-108 (audit L-5): what the owner is told to look at before refunding an order by hand.

const attempt = (over: Partial<SupplierCheckedAttempt> = {}): SupplierCheckedAttempt => ({
  status: 'UNKNOWN',
  supplierOrderId: null,
  tonTransfer: null,
  ...over,
});
const inReview = (...attempts: SupplierCheckedAttempt[]) =>
  supplierCheckOf('NEEDS_REVIEW', 'USDT', attempts);

it('names the supplier order when it is known', () => {
  const text = inReview(attempt({ supplierOrderId: 'ORD-7' }));
  expect(text).toContain('supplier order ORD-7');
});

it('without an id: the supplier list must be searched; not being known is no proof', () => {
  expect(inReview(attempt())).toContain('not known');
  const named = attempt({ supplierOrderId: 'ORD-7' });
  expect(inReview(named, attempt({ status: 'SENDING' }))).toContain('not known');
});

it('nothing to say: a TON-paid order, one out of review, a proven failure, nothing sent', () => {
  expect(supplierCheckOf('NEEDS_REVIEW', 'TON', [attempt()])).toBeNull();
  expect(supplierCheckOf('REFUNDED', 'USDT', [attempt()])).toBeNull();
  expect(inReview(attempt({ status: 'FAILED' }))).toBeNull();
  expect(inReview()).toBeNull();
});
