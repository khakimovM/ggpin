import { AdminOrderListQuerySchema } from '@repo/shared';
import { orderListWhere, searchCondition } from '../admin-order-search';

// docs/04 «Ro‘yxat filtrlari»: every filter is a bind parameter; `q` picks exactly one meaning.

const query = (raw: Record<string, string>) =>
  AdminOrderListQuerySchema.parse({ page: '1', limit: '20', ...raw });

describe('admin order search (q)', () => {
  it('#1042 and 1042 are the order number', () => {
    for (const q of ['#1042', '1042']) {
      const sql = searchCondition(q);
      expect(sql.sql).toContain('o."number" = ?');
      expect(sql.values).toEqual([1042]);
    }
  });

  it('a number past int4 matches nothing (never an error)', () => {
    expect(searchCondition('#9999999999').sql).toBe('FALSE');
  });

  it('@username compares lower(username) (the S10a index), the value bound', () => {
    const sql = searchCondition('@Some_One');
    expect(sql.sql).toContain('lower(u."username") = lower(?)');
    expect(sql.values).toEqual(['Some_One']);
  });

  it('64 hex is a TON transaction hash, lower-cased', () => {
    const hash = 'AB'.repeat(32);
    const sql = searchCondition(hash);
    expect(sql.sql).toContain('t."txHash" = ?');
    expect(sql.values).toEqual([hash.toLowerCase()]);
  });

  it('anything else matches nothing', () => {
    for (const q of ['someone', '@', "1'; DROP TABLE", 'a'.repeat(63)]) {
      expect([q, searchCondition(q).sql]).toEqual([q, 'FALSE']);
    }
  });
});

describe('admin order list WHERE', () => {
  it('no filter is TRUE', () => {
    expect(orderListWhere(query({})).sql).toBe('TRUE');
  });

  it('every filter is ANDed with its values bound, never spliced', () => {
    const sql = orderListWhere(
      query({
        status: 'HELD,NEEDS_REVIEW',
        productId: 'cm0000000000000000000000a',
        userId: 'cm0000000000000000000000b',
        adapter: 'FRAGMENT',
        from: '2026-11-01T00:00:00.000Z',
        to: '2026-11-02T00:00:00.000Z',
        minTiyin: '100',
        maxTiyin: '200',
        q: '#7',
      }),
    );
    expect(sql.sql.split(' AND ').length).toBeGreaterThanOrEqual(9);
    expect(sql.values).toEqual([
      ['HELD', 'NEEDS_REVIEW'],
      'cm0000000000000000000000a',
      'cm0000000000000000000000b',
      'FRAGMENT',
      '2026-11-01T00:00:00.000Z',
      '2026-11-02T00:00:00.000Z',
      '100',
      '200',
      7,
    ]);
    expect(sql.sql).toContain('(o."priceTiyin" - o."discountTiyin") >= ?::bigint');
    expect(sql.sql).toContain('ORDER BY a."attemptNo" DESC LIMIT 1) = ?');
  });

  it('the query schema: limit 101 and min > max are refused', () => {
    expect(AdminOrderListQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(AdminOrderListQuerySchema.safeParse({ minTiyin: '2', maxTiyin: '1' }).success).toBe(
      false,
    );
  });
});
