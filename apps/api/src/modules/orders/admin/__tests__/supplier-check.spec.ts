import { supplierCheckOf, type SupplierCheckedAttempt } from '../supplier-check';

// D-108 (audit L-5): what the owner is told to look at before refunding an order by hand.

const attempt = (over: Partial<SupplierCheckedAttempt> = {}): SupplierCheckedAttempt => ({
  status: 'UNKNOWN',
  supplierOrderId: null,
  tonTransfer: null,
  response: null,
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

it('its request never left (TOO_OLD): nothing is searched for', () => {
  const tooOld = { supplier: { send: 'TOO_OLD' } };
  const text = inReview(attempt({ response: tooOld }));
  expect(text).toContain('never left');
  expect(text).not.toMatch(/search|not known/);
  // Only for the attempt it is said about, and never against a known id.
  expect(inReview(attempt({ response: tooOld }), attempt())).toContain('not known');
  expect(inReview(attempt({ response: tooOld, supplierOrderId: 'ORD-7' }))).toContain('ORD-7');
  expect(inReview(attempt({ response: { supplier: { send: 'NOT_SENT' } } }))).toContain(
    'not known',
  );
});

it('nothing to say: a TON-paid order, one out of review, a proven failure, nothing sent', () => {
  expect(supplierCheckOf('NEEDS_REVIEW', 'TON', [attempt()])).toBeNull();
  expect(supplierCheckOf('REFUNDED', 'USDT', [attempt()])).toBeNull();
  expect(inReview(attempt({ status: 'FAILED' }))).toBeNull();
  expect(inReview()).toBeNull();
});
