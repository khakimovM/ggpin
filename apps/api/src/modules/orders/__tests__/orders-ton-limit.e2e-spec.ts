import { Logger } from '@nestjs/common';
import { CreateOrderResponseSchema } from '@repo/shared';
import { COST_NANO } from './orders-e2e.fixtures';
import { useOrdersE2e } from './orders-e2e.helpers';

// K7: the checkout re-checks the quote's locked TON cost against CHECKOUT_MAX_TON_NANO under the
// wallet lock. Here the limit is exactly the fixture cost: a quote locked at that cost is sold, one
// locked a nanoton above it (priced before the owner lowered the limit) is refused like an expired
// quote and nothing is written: no order, no debit, the quote stays unused.
describe('POST /orders (e2e): the checkout TON limit (K7)', () => {
  const t = useOrdersE2e({ config: { CHECKOUT_MAX_TON_NANO: COST_NANO } });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('a quote whose TON cost is exactly the limit is sold and debited', async () => {
    const user = await t.newUser();
    await t.fund(user.id, 1_000_000n);
    const quote = await t.quote(user.id, { costMinor: COST_NANO });
    const res = await t.order(user, quote.id);
    expect(res.status).toBe(201);
    const { order } = CreateOrderResponseSchema.parse(res.body.data);
    expect(order.status).toBe('PAID');
    const row = await t.db().order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.costMinor).toBe(COST_NANO);
  });

  it('one nanoton above the limit: 410 QUOTE_EXPIRED, logged by quote id, nothing written', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const user = await t.newUser();
    await t.fund(user.id, 1_000_000n);
    const quote = await t.quote(user.id, { costMinor: COST_NANO + 1n });
    const res = await t.order(user, quote.id);
    expect([res.status, res.body.error?.code]).toEqual([410, 'QUOTE_EXPIRED']);
    const db = t.db();
    expect(await db.order.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.ledgerEntry.count({ where: { userId: user.id, kind: 'PURCHASE' } })).toBe(0);
    expect((await db.quote.findUniqueOrThrow({ where: { id: quote.id } })).usedAt).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      `quote ${quote.id} costs more TON than CHECKOUT_MAX_TON_NANO: refused as expired`,
    );
  });

  it('another user’s quote above the limit is still 404 (ownership first)', async () => {
    const owner = await t.newUser();
    const other = await t.newUser();
    await t.fund(other.id, 1_000_000n);
    const quote = await t.quote(owner.id, { costMinor: COST_NANO + 1n });
    const res = await t.order(other, quote.id);
    expect([res.status, res.body.error?.code]).toEqual([404, 'NOT_FOUND']);
  });
});
