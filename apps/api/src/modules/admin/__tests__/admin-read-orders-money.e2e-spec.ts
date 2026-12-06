import { randomBytes } from 'node:crypto';
import { buildOrdersCatalog, type OrdersCatalog } from '../../orders/__tests__/orders-e2e.fixtures';
import { useAdminE2e } from './admin-e2e.harness';
import { otherAdminAction, refundedOrder } from './admin-read-orders-money.fixtures';
import { ordersUser, partialRefund, tonOrder } from './admin-read-orders.fixtures';
import { checkRead } from './admin-read.schemas';

const A = '/api/v1/admin';
type Row = Record<string, unknown>;
type Detail = Row & { ledger: Row[] };
type Kpi = { revenueTiyin: string; grossProfitTiyin: string };

/** The order total of the fixture catalog's quote (price − discount), in tiyin. */
const TOTAL = 550_000n;

// The money of the admin order page (S10c, CR #2, D-78 (6), (9)): `refundedTiyin` counts the
// order's own REFUND and the REFUND entries of its ORDER_REFUND audit rows, nothing else; the
// ledger shows every entry of the order and of its audit rows; the dashboard subtracts the
// partial refunds of a DELIVERED order from revenue and profit, and only those.
describe('admin read: order refunds and the dashboard (real app)', () => {
  const t = useAdminE2e();
  let catalog: OrdersCatalog;
  let user = { id: '', username: '' };
  let adminId = '';
  let owner = '';
  let refunded = '';
  let mixed = '';

  beforeAll(async () => {
    catalog = await buildOrdersCatalog(t.db(), randomBytes(4).toString('hex'));
    user = await ordersUser(t.db());
    const ownerAdmin = await t.newAdmin('OWNER');
    adminId = ownerAdmin.id;
    owner = (await t.login(ownerAdmin)).cookie;
    refunded = await refundedOrder(t.db(), catalog, user.id);
    mixed = (await deliveredOrder()).orderId;
    await partialRefund(t.db(), { orderId: mixed, userId: user.id, adminId, amountTiyin: 40_000n });
    await otherAdminAction(t.db(), {
      orderId: mixed,
      userId: user.id,
      adminId,
      kind: 'REFUND',
      amountTiyin: 7_000n,
    });
  });

  const deliveredOrder = () =>
    tonOrder(t.db(), catalog, user.id, {
      network: 'mainnet',
      transfer: 'CONFIRMED',
      ton: () => ({}),
      end: 'DELIVERED',
    });

  const get = async <T>(url: string): Promise<T> => {
    const res = await t.request('GET', url, t.spa({ cookie: owner }));
    checkRead(url, res.statusCode, res.json());
    expect([url, res.statusCode]).toEqual([url, 200]);
    return res.json<{ data: T }>().data;
  };
  const entries = (body: Detail) =>
    body.ledger.map((e) => [e['kind'], e['refType'], e['amountTiyin']]);

  it('(a) a REFUNDED order: refundedTiyin is its whole total, from its own ORDER refund', async () => {
    const body = await get<Detail>(`${A}/orders/${refunded}`);
    expect(body['status']).toBe('REFUNDED');
    expect(body['totalTiyin']).toBe(TOTAL.toString());
    expect(body['refundedTiyin']).toBe(body['totalTiyin']);
    expect(entries(body)).toEqual([
      ['PURCHASE', 'ORDER', (-TOTAL).toString()],
      ['REFUND', 'ORDER', TOTAL.toString()],
    ]);
  });

  it('(b) an ADMIN_ACTION entry of a non-refund audit row: in the ledger, not in refundedTiyin', async () => {
    const body = await get<Detail>(`${A}/orders/${mixed}`);
    expect(body['status']).toBe('DELIVERED');
    expect(body['refundedTiyin']).toBe('40000');
    expect(entries(body)).toHaveLength(3);
    expect(entries(body)).toEqual(
      expect.arrayContaining([
        ['PURCHASE', 'ORDER', (-TOTAL).toString()],
        ['REFUND', 'ADMIN_ACTION', '40000'],
        ['REFUND', 'ADMIN_ACTION', '7000'],
      ]),
    );
  });

  it('(c) dashboard: a partial refund of a DELIVERED order lowers revenue and profit by itself only', async () => {
    const order = await deliveredOrder();
    const row = await t.db().order.findUniqueOrThrow({
      where: { id: order.orderId },
      select: { deliveredAt: true },
    });
    const at = row.deliveredAt?.getTime();
    if (at === undefined) throw new Error('the order has no deliveredAt');
    // Two windows around the delivery that differ by 1 ms: two cache keys, the same orders.
    const kpi = async (fromMs: number): Promise<Kpi> => {
      const from = new Date(fromMs).toISOString();
      const to = new Date(at + 60_000).toISOString();
      const data = await get<{ kpi: Kpi }>(`${A}/dashboard?period=range&from=${from}&to=${to}`);
      return data.kpi;
    };
    const before = await kpi(at - 60_000);
    await partialRefund(t.db(), {
      orderId: order.orderId,
      userId: user.id,
      adminId,
      amountTiyin: 40_000n,
    });
    // Not a refund: the dashboard must not take it off.
    await otherAdminAction(t.db(), {
      orderId: order.orderId,
      userId: user.id,
      adminId,
      kind: 'REFUND',
      amountTiyin: 7_000n,
    });
    const after = await kpi(at - 60_001);
    expect(BigInt(before.revenueTiyin) - BigInt(after.revenueTiyin)).toBe(40_000n);
    expect(BigInt(before.grossProfitTiyin) - BigInt(after.grossProfitTiyin)).toBe(40_000n);
  });
});
