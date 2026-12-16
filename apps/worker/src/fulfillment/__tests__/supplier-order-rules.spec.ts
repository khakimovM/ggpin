import type { SupplierConfirmResult } from '../../adapters/supplier-orders';
import { checkedConfirm, maySameRecipient, supplierAnswerText } from '../supplier-order-rules';

// The fixed rules of D-108, pure: who may be the same player, and which answer is about our order.

type Fields = Record<string, string>;

describe('maySameRecipient', () => {
  const player: Fields = { playerId: '5123456789', zone: '2001' };
  it.each<[string, Fields, Fields, boolean]>([
    ['the same form', player, { ...player }, true],
    [
      'another display name',
      { ...player, displayName: 'A' },
      { ...player, displayName: 'B' },
      true,
    ],
    ['spaces, case, leading zeros', player, { playerId: ' 05123456789 ', zone: '002001' }, true],
    ['letters by case', { playerId: 'AbC' }, { playerId: 'aBc' }, true],
    ['another player', player, { ...player, playerId: '5123456780' }, false],
    ['another zone', player, { ...player, zone: '2002' }, false],
    ['the zone known on one side only', player, { playerId: player['playerId'] ?? '' }, true],
    ['nothing to compare', player, { username: 'somebody' }, true],
    ['zeros that are the whole value', { zone: '0' }, { zone: '000' }, true],
  ])('%s', (_name, a, b, same) => {
    expect(maySameRecipient(a, b)).toBe(same);
    expect(maySameRecipient(b, a)).toBe(same);
  });
});

describe('checkedConfirm', () => {
  const own: SupplierConfirmResult = { status: 'DELIVERED', supplierOrderId: 'ORD-1' };
  const MISMATCH = { status: 'UNKNOWN', detail: 'SUPPLIER_ORDER_MISMATCH' };

  it('keeps an answer about the order that was asked about', () => {
    expect(checkedConfirm(own, 'ORD-1')).toBe(own);
    const unknown: SupplierConfirmResult = { status: 'UNKNOWN', detail: 'shape' };
    expect(checkedConfirm(unknown, 'ORD-1')).toBe(unknown);
  });

  it('turns an answer about another order, or about none, into UNKNOWN', () => {
    expect(checkedConfirm(own, 'ORD-2')).toEqual(MISMATCH);
    expect(checkedConfirm(own, 'ord-1')).toEqual(MISMATCH);
    const nameless = { status: 'PENDING' } as unknown as SupplierConfirmResult;
    expect(checkedConfirm(nameless, 'ORD-1')).toEqual(MISMATCH);
  });
});

it('supplierAnswerText: one short line without secrets', () => {
  expect(supplierAnswerText(undefined)).toBe('');
  expect(supplierAnswerText('a\r\nb‮c')).toBe('a  b c');
  expect(supplierAnswerText('x'.repeat(5_000)).length).toBeLessThan(400);
});
