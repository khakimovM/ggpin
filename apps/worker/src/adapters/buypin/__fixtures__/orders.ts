// What buypin.net answers about orders. NOT recordings: no order was ever placed by us. The created
// order, its status and the refusals are copied from the published guide; the order LIST is an
// ASSUMPTION (docs/suppliers/buypin.md §3a): the guide documents neither its rows nor its `meta`.
// All ids are invented.

export const CREATED = {
  success: true,
  data: {
    order_id: 'S1-8F2KQ7',
    product_id: '60uc',
    status: 'processing',
    pin_code: null,
    message: null,
  },
};

export const statusAnswer = (status: unknown, orderId: unknown = 'S1-8F2KQ7') => ({
  success: true,
  data: { order_id: orderId, status, pin_code: null, message: null },
});

export const REFUSAL = { success: false, message: 'anything at all' };

export const row = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  order_id: 'S1-8F2KQ7',
  status: 'processing',
  product_id: '60uc',
  product_name: '60 UC',
  game_user_id: '512345678',
  game_zone_id: null,
  total_amount: 0.907,
  created_at: '2026-12-16T15:00:05+05:00',
  ...patch,
});

export const listAnswer = (rows: readonly unknown[], page = 1, lastPage = 1) => ({
  success: true,
  data: rows,
  meta: { current_page: page, last_page: lastPage, per_page: 100, total: rows.length },
});
