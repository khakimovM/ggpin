import {
  FRAGMENT_ADAPTER_METHODS,
  FRAGMENT_PRODUCT_SPECS,
  fragmentUnits,
  initForm,
  linkForm,
  searchForm,
} from '../fragment-forms';

// What the real Fragment adapter sends (phase 5 S8). The names and fields mirror the owner's
// recorder; whether Fragment accepts them is confirmed by the fixtures (phase 2), not here.

describe('fragmentUnits', () => {
  it.each([
    ['STARS', null, 50, 50],
    ['STARS', 'sku', 1, 1],
    ['STARS', null, 0, null],
    ['STARS', null, -5, null],
    ['STARS', null, 2.5, null],
    ['PREMIUM', 'sku', 3, 3],
    ['PREMIUM', 'sku', 6, 6],
    ['PREMIUM', 'sku', 12, 12],
    ['PREMIUM', 'sku', 1, null],
    ['PREMIUM', 'sku', 24, null],
    ['PREMIUM', null, 3, null],
  ] as const)('%s sku=%s quantity=%d -> %s', (kind, sku, quantity, expected) => {
    expect(fragmentUnits(kind, { id: sku, quantity })).toBe(expected);
  });
});

describe('forms', () => {
  it('a check asks Stars with an empty quantity and Premium for 3 months (Q14)', () => {
    expect(searchForm('STARS', 'u_name', null)).toEqual({ query: 'u_name', quantity: '' });
    expect(searchForm('PREMIUM', 'u_name', null)).toEqual({ query: 'u_name', months: '3' });
  });

  it("a payment searches again with the order's own units", () => {
    expect(searchForm('STARS', 'u_name', 75)).toEqual({ query: 'u_name', quantity: '75' });
    expect(searchForm('PREMIUM', 'u_name', 12)).toEqual({ query: 'u_name', months: '12' });
  });

  it('init pays in TON for Stars and Premium; Premium carries the months', () => {
    expect(initForm('STARS', 'r', 50)).toEqual({
      recipient: 'r',
      quantity: '50',
      payment_method: 'ton',
    });
    expect(initForm('PREMIUM', 'r', 6)).toEqual({
      recipient: 'r',
      months: '6',
      payment_method: 'ton',
    });
  });

  it('the link never shows the sender (Q5) and sends no TON Connect data yet', () => {
    expect(linkForm('req')).toEqual({ id: 'req', transaction: '1', show_sender: '0' });
  });

  it('each product has its own page and methods, all from the allowed list', () => {
    expect(FRAGMENT_PRODUCT_SPECS.STARS.pagePath).toBe('/stars/buy');
    expect(FRAGMENT_PRODUCT_SPECS.PREMIUM.pagePath).toBe('/premium/gift');
    for (const spec of Object.values(FRAGMENT_PRODUCT_SPECS)) {
      for (const method of [spec.search, spec.init, spec.link]) {
        expect(FRAGMENT_ADAPTER_METHODS).toContain(method);
      }
    }
    // Nothing that submits a signed transaction back to Fragment.
    expect(FRAGMENT_ADAPTER_METHODS.some((m) => /confirm|send|submit/i.test(m))).toBe(false);
  });
});
