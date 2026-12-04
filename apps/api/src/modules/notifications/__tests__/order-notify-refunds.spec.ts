import { ORDER_NOTIFY_KINDS, tgOutboxJobSchema, type OrderNotifyKind } from '@repo/shared';
import { OrderSourceMissingError, type OrderNotifyResult } from '../order-notify.renderer';
import { norm, orderRenderer, orderRow } from './order-notify.test-fixtures';

// Phase 9 S10h: the cancel and refund messages. The uz/ru snapshots of every kind live in
// order-notify.renderer.spec.ts; here are the rules that make a message "stale" and the amount.
const DELIVERED_AT = new Date('2030-01-01T09:00:00Z');
const NEW_KINDS = [
  'ORDER_CANCELLED',
  'ORDER_REFUNDED_AFTER_DELIVERY',
  'ORDER_PARTIAL_REFUND',
] as const satisfies readonly OrderNotifyKind[];

function message(result: OrderNotifyResult) {
  if (result.kind !== 'message') throw new Error(`expected a message, got ${result.kind}`);
  return tgOutboxJobSchema.parse(result.job);
}

const REF = 'cmorder1_cmaudit1';
type Row = Parameters<typeof orderRow>[0];

describe('ORDER_CANCELLED', () => {
  const sources = (over: Row, moved = true) => ({
    order: () => Promise.resolve(orderRow(over)),
    orderRefund: () => Promise.resolve({ amountTiyin: 5_000_000n }),
    orderMoved: () => Promise.resolve(moved),
  });

  it.each([
    ['uz', '↩️ #1042 buyurtma bekor qilindi. 50 000 so‘m balansingizga qaytarildi.'],
    ['ru', '↩️ Заказ #1042 отменён. 50 000 сум возвращено на ваш баланс.'],
  ] as const)('%s text with the amount of the REFUND entry', async (locale, expected) => {
    const user = { ...orderRow().user, locale };
    const renderer = orderRenderer(sources({ status: 'REFUNDED', user }));
    expect(norm(message(await renderer.render('ORDER_CANCELLED', 'cmorder1'))).text).toBe(expected);
  });

  it('asks for the CANCELLED to REFUNDED event of that order, and for its REFUND entry', async () => {
    const moved = jest.fn((_id: string, _from: string, _to: string) => Promise.resolve(true));
    const refund = jest.fn((_id: string) => Promise.resolve({ amountTiyin: 100n }));
    const renderer = orderRenderer({
      order: () => Promise.resolve(orderRow({ status: 'REFUNDED' })),
      orderMoved: moved,
      orderRefund: refund,
    });
    await renderer.render('ORDER_CANCELLED', 'cmorder1');
    expect(moved).toHaveBeenCalledWith('cmorder1', 'CANCELLED', 'REFUNDED');
    expect(refund).toHaveBeenCalledWith('cmorder1');
  });

  it.each<[string, Row, boolean]>([
    ['not refunded yet', { status: 'CANCELLED' }, true],
    ['delivered once', { status: 'REFUNDED', deliveredAt: DELIVERED_AT }, true],
    ['failed, not cancelled (no CANCELLED to REFUNDED event)', { status: 'REFUNDED' }, false],
  ])('stale: %s', async (_name, over, moved) => {
    const renderer = orderRenderer(sources(over, moved));
    await expect(renderer.render('ORDER_CANCELLED', 'cmorder1')).resolves.toEqual({
      kind: 'skipped-stale',
    });
  });

  it('stale without its REFUND entry', async () => {
    const renderer = orderRenderer({
      order: () => Promise.resolve(orderRow({ status: 'REFUNDED' })),
      orderMoved: () => Promise.resolve(true),
    });
    await expect(renderer.render('ORDER_CANCELLED', 'cmorder1')).resolves.toEqual({
      kind: 'skipped-stale',
    });
  });
});

describe('ORDER_REFUNDED_AFTER_DELIVERY', () => {
  const sources = (over: Row, amount: bigint | null = 7_500_000n, moved = true) => ({
    order: () => Promise.resolve(orderRow(over)),
    orderRefund: () => Promise.resolve(amount === null ? null : { amountTiyin: amount }),
    orderMoved: () => Promise.resolve(moved),
  });

  it.each([
    ['uz', '↩️ #1042 buyurtma uchun 75 000 so‘m balansingizga qaytarildi.'],
    ['ru', '↩️ По заказу #1042 75 000 сум возвращено на ваш баланс.'],
  ] as const)('%s text', async (locale, expected) => {
    const user = { ...orderRow().user, locale };
    const renderer = orderRenderer(
      sources({ status: 'REFUNDED', deliveredAt: DELIVERED_AT, user }),
    );
    const job = message(await renderer.render('ORDER_REFUNDED_AFTER_DELIVERY', 'cmorder1'));
    expect(norm(job).text).toBe(expected);
  });

  it('asks for exactly one DELIVERED to REFUNDED event of that order (SA I-7)', async () => {
    const moved = jest.fn((_id: string, _from: string, _to: string) => Promise.resolve(true));
    const renderer = orderRenderer({
      order: () => Promise.resolve(orderRow({ status: 'REFUNDED', deliveredAt: DELIVERED_AT })),
      orderRefund: () => Promise.resolve({ amountTiyin: 100n }),
      orderMoved: moved,
    });
    expect((await renderer.render('ORDER_REFUNDED_AFTER_DELIVERY', 'cmorder1')).kind).toBe(
      'message',
    );
    expect(moved.mock.calls).toEqual([['cmorder1', 'DELIVERED', 'REFUNDED']]);
  });

  it.each<[string, Row, bigint | null, boolean]>([
    ['never delivered', { status: 'REFUNDED' }, 1n, true],
    [
      'still delivered (a partial refund)',
      { status: 'DELIVERED', deliveredAt: DELIVERED_AT },
      1n,
      true,
    ],
    ['no REFUND entry', { status: 'REFUNDED', deliveredAt: DELIVERED_AT }, null, true],
    [
      'deliveredAt set but no DELIVERED to REFUNDED event',
      { status: 'REFUNDED', deliveredAt: DELIVERED_AT },
      1n,
      false,
    ],
  ])('stale: %s', async (_name, over, amount, moved) => {
    const renderer = orderRenderer(sources(over, amount, moved));
    await expect(renderer.render('ORDER_REFUNDED_AFTER_DELIVERY', 'cmorder1')).resolves.toEqual({
      kind: 'skipped-stale',
    });
  });
});

describe('ORDER_PARTIAL_REFUND', () => {
  const delivered: Row = { status: 'DELIVERED', deliveredAt: DELIVERED_AT };

  it.each([
    ['uz', '↩️ #1042 buyurtma uchun 20 000 so‘m qisman qaytarildi.'],
    ['ru', '↩️ По заказу #1042 частично возвращено 20 000 сум.'],
  ] as const)('%s text: the amount is the ADMIN_ACTION entry', async (locale, expected) => {
    const user = { ...orderRow().user, locale };
    const renderer = orderRenderer({
      order: () => Promise.resolve(orderRow({ ...delivered, user })),
      orderPartialRefund: () => Promise.resolve({ amountTiyin: 2_000_000n }),
    });
    expect(norm(message(await renderer.render('ORDER_PARTIAL_REFUND', REF))).text).toBe(expected);
  });

  it('reads the order id and the audit id out of <orderId>_<auditId>', async () => {
    const order = jest.fn((_id: string) => Promise.resolve(orderRow(delivered)));
    const partial = jest.fn((_orderId: string, _auditId: string) =>
      Promise.resolve({ amountTiyin: 100n }),
    );
    const renderer = orderRenderer({ order, orderPartialRefund: partial });
    await renderer.render('ORDER_PARTIAL_REFUND', REF);
    expect(order).toHaveBeenCalledWith('cmorder1');
    expect(partial).toHaveBeenCalledWith('cmorder1', 'cmaudit1');
  });

  it.each<[string, Row]>([
    ['a REFUNDED order (a full refund)', { status: 'REFUNDED', deliveredAt: DELIVERED_AT }],
    ['not delivered', { status: 'PROCESSING' }],
  ])('stale: %s', async (_name, over) => {
    const renderer = orderRenderer({
      order: () => Promise.resolve(orderRow(over)),
      orderPartialRefund: () => Promise.resolve({ amountTiyin: 100n }),
    });
    await expect(renderer.render('ORDER_PARTIAL_REFUND', REF)).resolves.toEqual({
      kind: 'skipped-stale',
    });
  });

  it('stale without a REFUND entry for that audit row (or one of another customer)', async () => {
    const renderer = orderRenderer({
      order: () => Promise.resolve(orderRow(delivered)),
      orderPartialRefund: () => Promise.resolve(null),
    });
    await expect(renderer.render('ORDER_PARTIAL_REFUND', REF)).resolves.toEqual({
      kind: 'skipped-stale',
    });
  });

  it('a ref that is not <orderId>_<auditId> names no order', async () => {
    const renderer = orderRenderer({ order: () => Promise.resolve(orderRow(delivered)) });
    await expect(renderer.render('ORDER_PARTIAL_REFUND', 'cmorder1')).rejects.toBeInstanceOf(
      OrderSourceMissingError,
    );
  });
});

describe('every new message', () => {
  it.each(NEW_KINDS)('%s: nothing from the row can add markup (HTML-escaped)', async (kind) => {
    const row = orderRow({
      status: kind === 'ORDER_PARTIAL_REFUND' ? 'DELIVERED' : 'REFUNDED',
      deliveredAt: kind === 'ORDER_CANCELLED' ? null : DELIVERED_AT,
      // Free text of the row never reaches these three messages.
      recipient: { username: 'a<b>c', displayName: '<b>Boss</b> & co' },
      product: { nameUz: '<i>Stars</i>', nameRu: '<i>Stars</i>' },
    });
    const renderer = orderRenderer({
      order: () => Promise.resolve(row),
      orderRefund: () => Promise.resolve({ amountTiyin: 100n }),
      orderMoved: () => Promise.resolve(true),
      orderPartialRefund: () => Promise.resolve({ amountTiyin: 100n }),
    });
    const refId = kind === 'ORDER_PARTIAL_REFUND' ? REF : 'cmorder1';
    const { text } = message(await renderer.render(kind, refId));
    expect(text).not.toMatch(/[<>&]/);
  });

  it('the kinds are part of ORDER_NOTIFY_KINDS', () => {
    for (const kind of NEW_KINDS) expect(ORDER_NOTIFY_KINDS).toContain(kind);
  });
});
