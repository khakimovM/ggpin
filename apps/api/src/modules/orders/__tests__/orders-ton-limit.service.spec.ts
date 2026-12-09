import { Logger } from '@nestjs/common';
import { BODY, IDEM, NOW, failure, quoteRow, setup, storedRow } from './orders.fixtures';

// K7: the checkout re-checks the quote's locked TON cost against CHECKOUT_MAX_TON_NANO under the
// wallet lock. A quote priced before the owner lowered the limit is refused like an expired one
// (410, a deciding answer for the client), before the balance is read: nothing written.
const COST = quoteRow().costMinor;
const WRITES = ['insert', 'ledger', 'used', 'commit', 'effects'];

afterEach(() => {
  jest.restoreAllMocks();
});

describe('OrdersService.create: the checkout TON limit (K7)', () => {
  it('a TON cost exactly at the limit is sold', async () => {
    const { service, calls } = setup({ checkoutMaxTonNano: COST.toString() });
    await service.create('u1', IDEM, BODY);
    expect(calls).toContain('commit');
  });

  it('one nanoton above the limit: 410 QUOTE_EXPIRED, logged by quote id, nothing written', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, calls } = setup({ checkoutMaxTonNano: (COST - 1n).toString() });
    expect((await failure(service.create('u1', IDEM, BODY))).code).toBe('QUOTE_EXPIRED');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('quote q1'));
    for (const write of WRITES) expect(calls).not.toContain(write);
    expect(calls).not.toContain('balance');
  });

  it('a USDT cost (supplier, no TON payout) is not limited', async () => {
    const quote = quoteRow({ costCurrency: 'USDT', costMinor: 10n ** 12n });
    const { service, calls } = setup({ quote, checkoutMaxTonNano: '1' });
    await service.create('u1', IDEM, BODY);
    expect(calls).toContain('commit');
  });

  it('an unknown cost currency is refused, fail closed (SA K7-L1): 410, nothing written', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const quote = quoteRow({ costCurrency: 'STARS' });
    const { service, calls } = setup({ quote });
    expect((await failure(service.create('u1', IDEM, BODY))).code).toBe('QUOTE_EXPIRED');
    for (const write of WRITES) expect(calls).not.toContain(write);
  });

  it('a replay of an order paid before the limit was lowered still answers 201', async () => {
    const { service, calls } = setup({ stored: storedRow(), checkoutMaxTonNano: '1' });
    const { order } = await service.create('u1', IDEM, BODY);
    expect(order.id).toBe('o1');
    expect(calls).not.toContain('quote');
  });

  it('an expired quote above the limit is still QUOTE_EXPIRED (one answer)', async () => {
    const quote = quoteRow({ expiresAt: new Date(NOW.getTime() - 1) });
    const { service } = setup({ quote, checkoutMaxTonNano: '1' });
    expect((await failure(service.create('u1', IDEM, BODY))).code).toBe('QUOTE_EXPIRED');
  });
});
