import type { OrderShow } from '../../modules/orders/admin/order-admin-read.service';
import { printShow } from '../order-view';
import { NO_SESSION, fakeApp } from './fake-cli';
import { scriptedIo } from './scripted-io';

// D-108 (audit L-5): `order:show` names the supplier's own order id and, while the order is in
// review, says what to look at before a refund. The adapter's raw answer is never printed.

const show = (supplierOrderId: string | null, status: OrderShow['order']['status']): OrderShow => ({
  order: {
    id: 'ckorder0000000000000000001',
    number: 1042,
    status,
    statusReason: 'ADAPTER_ERROR',
    priceTiyin: 1_795_100n,
    discountTiyin: 0n,
    quantity: 86,
    createdAt: new Date('2026-12-15T09:59:00.000Z'),
    product: { slug: 'mobile-legends', deliveryType: 'GAME_ID' },
    userId: 'ckuser00000000000000000001',
    costCurrency: 'USDT',
    deliveredAt: null,
    updatedAt: new Date('2026-12-15T10:10:00.000Z'),
    events: [],
    attempts: [
      {
        id: 'ckattempt00000000000000001',
        attemptNo: 1,
        adapter: 'SIM_GAMES',
        status: 'UNKNOWN',
        externalRef: 'sim-games-ckorder0000000000000000001',
        supplierOrderId,
        error: null,
        response: { confirmResponse: { player: '5123456789' } },
        createdAt: new Date('2026-12-15T10:00:00.000Z'),
        tonTransfer: null,
      },
    ],
  },
  ledger: [],
  audits: [],
});

function printed(row: OrderShow): string {
  const terminal = scriptedIo([]);
  printShow({ app: fakeApp(new Map()), io: terminal.io, session: NO_SESSION }, row);
  return terminal.out.join('\n');
}

it('the id and the reminder, never the raw answer', () => {
  const text = printed(show('ORD-77', 'NEEDS_REVIEW'));
  expect(text).toMatch(/attempt=.*supplierOrderId=ORD-77/);
  expect(text).toMatch(/supplierCheck=.*ORD-77/);
  expect(text).not.toContain('5123456789');
});

it('no id: shown as missing, with the reminder to search', () => {
  const text = printed(show(null, 'NEEDS_REVIEW'));
  expect(text).toMatch(/attempt=.*supplierOrderId=-/);
  expect(text).toMatch(/supplierCheck=.*not known/);
});

it('an order out of review has no reminder', () => {
  expect(printed(show('ORD-77', 'DELIVERED'))).not.toContain('supplierCheck');
});
