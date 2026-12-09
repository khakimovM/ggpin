import { bySku, byQty, setup } from './quotes.fixtures';

// SA I-7 (D-87): PriceBookService.evaluateUnchecked does not refuse a fixed price below its floor
// (the admin preview shows it). A quote must only ever price through price(), which refuses it.
describe('QuotesService price path', () => {
  it('a pack and a typed quantity are priced through price(), never evaluateUnchecked()', async () => {
    const { service, priceBook, calls } = setup();
    await service.create('u1', bySku({ skuId: 's100' }));
    await service.create('u1', byQty(150));
    expect(priceBook.price).toHaveBeenCalledTimes(2);
    expect(priceBook.evaluateUnchecked).not.toHaveBeenCalled();
    expect(calls).not.toContain('evaluateUnchecked');
  });
});
