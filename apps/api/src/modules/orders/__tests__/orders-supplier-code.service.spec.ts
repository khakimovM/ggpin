import { Logger } from '@nestjs/common';
import { BODY, IDEM, failure, quoteRow, setup, storedRow } from './orders.fixtures';

// D-109: the pack's supplier code changed after the quote was priced. The worker would HOLD the
// order, so the checkout refuses the quote like an expired one, before the balance is read.
const WRITES = ['insert', 'ledger', 'used', 'commit', 'effects'];
const priced = (adapter: string, supplierSku: string | null, current: string | null) =>
  quoteRow({
    costSnapshot: { adapter, skuId: 's50', supplierSku },
    sku: { supplierSku: current },
  });

afterEach(() => {
  jest.restoreAllMocks();
});

describe('OrdersService.create: the supplier code of the quote (D-109)', () => {
  it('the same code is sold', async () => {
    const { service, calls } = setup({ quote: priced('SUPPLIER', 'pubg/60', 'pubg/60') });
    await service.create('u1', IDEM, BODY);
    expect(calls).toContain('commit');
  });

  it.each([
    ['changed', 'pubg/60', 'pubg/325'],
    ['cleared', 'pubg/60', null],
    ['never recorded', null, 'pubg/60'],
  ])('a code that was %s: 410 QUOTE_EXPIRED, nothing written', async (_case, was, now) => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, calls } = setup({ quote: priced('SUPPLIER', was, now) });
    expect((await failure(service.create('u1', IDEM, BODY))).code).toBe('QUOTE_EXPIRED');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('quote q1'));
    for (const write of [...WRITES, 'balance']) expect(calls).not.toContain(write);
  });

  it('a Fragment pack (Premium) has no code: sold whatever the package says', async () => {
    const { service, calls } = setup({ quote: priced('FRAGMENT', null, 'any') });
    await service.create('u1', IDEM, BODY);
    expect(calls).toContain('commit');
  });

  it('a replay of an order paid before the change still answers it (D-49)', async () => {
    const quote = priced('SUPPLIER', 'pubg/60', 'pubg/325');
    const { service, calls } = setup({ stored: storedRow(), quote });
    expect((await service.create('u1', IDEM, BODY)).order.id).toBe('o1');
    expect(calls).not.toContain('quote');
  });
});
