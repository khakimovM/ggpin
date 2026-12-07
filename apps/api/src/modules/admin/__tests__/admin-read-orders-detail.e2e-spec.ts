import { randomBytes } from 'node:crypto';
import { orderGrossProfitTiyin } from '@repo/shared';
import { buildOrdersCatalog, type OrdersCatalog } from '../../orders/__tests__/orders-e2e.fixtures';
import { useAdminE2e } from './admin-e2e.harness';
import {
  SENTINEL_ERROR,
  SENTINEL_NOTE,
  SENTINELS,
  orderNote,
  ordersUser,
  partialRefund,
  tonOrder,
  type TonOrder,
} from './admin-read-orders.fixtures';
import { orderLeaks } from './admin-read.scan';
import { checkRead } from './admin-read.schemas';

const A = '/api/v1/admin';
type Detail = Record<string, unknown> & {
  attempts: { error: string | null; facts: { ton: Record<string, unknown> | null } }[];
  tonTransfers: Record<string, unknown>[];
  ledger: Record<string, unknown>[];
  quote: Record<string, unknown>;
  notes: Record<string, unknown>[];
};

const H = (c: string): string => c.repeat(64);
/** The returning transaction of the late bounce; its own transaction is the transfer's. */
const RETURN = { returnTxHash: H('b'), returnLt: '48123456000009', returnedNanoTon: '230000000' };

// GET /admin/orders/:id (S10c, docs/04 «Tafsilot», D-78 (9), (10)): the facts projection and
// nothing else of the attempt's JSON, the explorer link of the transfer's own network, a witness
// conflict and a late fact shown on the transfer, the partial refunds in the ledger and in
// `refundedTiyin`, the notes, free text scrubbed, and SUPPORT without any cost. The witness,
// expiry and bounce states: admin-read-orders-ton.e2e-spec.ts; refunds and the dashboard:
// admin-read-orders-money.e2e-spec.ts.
describe('admin read: order detail (real app)', () => {
  const t = useAdminE2e();
  let catalog: OrdersCatalog;
  let delivered: TonOrder;
  let adminId = '';
  let owner = '';
  let operator = '';
  let support = '';

  beforeAll(async () => {
    catalog = await buildOrdersCatalog(t.db(), randomBytes(4).toString('hex'));
    const user = await ordersUser(t.db());
    delivered = await tonOrder(t.db(), catalog, user.id, {
      network: 'mainnet',
      transfer: 'CONFIRMED',
      // The worker records a late bounce of OUR transaction: the transfer's own hash and lt.
      ton: (row) => ({
        lateBounce: {
          txHash: row.txHash,
          txLt: row.txLt,
          ...RETURN,
          feeNanoTon: '5000',
          destinationTxHash: H('e'),
          orderStatus: 'DELIVERED',
        },
      }),
      end: 'DELIVERED',
      error: `HTTP 502 Authorization: Bearer ${SENTINEL_ERROR}`,
      note: `delivered; token=${SENTINEL_NOTE}`,
    });
    const ownerAdmin = await t.newAdmin('OWNER');
    adminId = ownerAdmin.id;
    owner = (await t.login(ownerAdmin)).cookie;
    operator = (await t.login(await t.newAdmin('OPERATOR'))).cookie;
    support = (await t.login(await t.newAdmin('SUPPORT'))).cookie;
    await partialRefund(t.db(), {
      orderId: delivered.orderId,
      userId: user.id,
      adminId,
      amountTiyin: 100_000n,
    });
    await partialRefund(t.db(), {
      orderId: delivered.orderId,
      userId: user.id,
      adminId,
      amountTiyin: 50_000n,
    });
    await orderNote(t.db(), delivered.orderId, adminId, 'checked with the customer');
  });

  const detail = async (orderId: string, cookie = owner): Promise<Detail> => {
    const url = `${A}/orders/${orderId}`;
    const res = await t.request('GET', url, t.spa({ cookie }));
    checkRead(url, res.statusCode, res.json());
    expect(res.statusCode).toBe(200);
    return res.json<{ data: Detail }>().data;
  };

  it('scan: no raw recipient, providerRef, request, response, BOC or idempotency key (every role)', async () => {
    // The scanner itself sees what is stored: an answer that passed the raw rows on would fail it
    // even without the strict response schema.
    const stored = await t.db().order.findUniqueOrThrow({
      where: { id: delivered.orderId },
      select: {
        recipient: true,
        idempotencyKey: true,
        attempts: { select: { request: true, response: true, error: true } },
        events: { select: { note: true } },
      },
    });
    expect(orderLeaks(stored.attempts[0]?.error, SENTINELS)).not.toEqual([]);
    expect(orderLeaks(stored.events, SENTINELS)).not.toEqual([]);
    expect(orderLeaks(stored.attempts[0]?.response, SENTINELS)).not.toEqual([]);
    expect(orderLeaks(stored.attempts[0]?.request, SENTINELS)).not.toEqual([]);
    expect(orderLeaks({ recipient: stored.recipient }, SENTINELS)).not.toEqual([]);
    expect(orderLeaks({ idempotencyKey: stored.idempotencyKey })).not.toEqual([]);
    for (const cookie of [owner, operator, support]) {
      const body = await detail(delivered.orderId, cookie);
      expect(orderLeaks(body, SENTINELS)).toEqual([]);
      expect(body['recipient']).toEqual({
        displayName: 'Some One',
        fields: { username: 'ro_someone' },
      });
    }
  });

  it('free text: the error and the event note are shown scrubbed, never with the secret', async () => {
    const body = await detail(delivered.orderId);
    const attempts = body.attempts;
    expect(attempts[0]?.error).toBe('HTTP 502 Authorization: Bearer [Redacted]');
    const events = body['events'] as { note: string | null }[];
    expect(events.map((e) => e.note)).toContain('delivered; token=[Redacted]');
  });

  it('mainnet explorer link, the late bounce on the facts and on the transfer', async () => {
    const body = await detail(delivered.orderId);
    expect(body.tonTransfers[0]).toMatchObject({
      network: 'mainnet',
      txHash: delivered.txHash,
      txLt: delivered.txLt,
      explorerUrl: `https://tonviewer.com/transaction/${delivered.txHash ?? ''}`,
      witnessConflict: false,
      lateFact: 'LATE_BOUNCE',
    });
    expect(body.attempts[0]?.facts.ton).toMatchObject({
      toAddress: `0:${'c'.repeat(64)}`,
      amountNanoTon: '235000000',
      lateBounce: { txHash: delivered.txHash, txLt: delivered.txLt, ...RETURN },
      witnessConflict: false,
    });
  });

  it('partial refunds: in the ledger as ADMIN_ACTION, summed in refundedTiyin; the note shows', async () => {
    const body = await detail(delivered.orderId);
    expect(body['status']).toBe('DELIVERED');
    expect(body['refundedTiyin']).toBe('150000');
    const kinds = body.ledger.map((e) => [e['kind'], e['refType'], e['amountTiyin']]);
    expect(kinds).toEqual(
      expect.arrayContaining([
        ['PURCHASE', 'ORDER', '-550000'],
        ['REFUND', 'ADMIN_ACTION', '100000'],
        ['REFUND', 'ADMIN_ACTION', '50000'],
      ]),
    );
    expect(kinds).toHaveLength(3);
    expect(body.notes).toEqual([expect.objectContaining({ text: 'checked with the customer' })]);
    expect(body.notes[0]?.['author']).toEqual(expect.objectContaining({ id: adminId }));
  });

  it('SUPPORT: every TON amount and the FX rate are null; OPERATOR and OWNER get values (SA #1)', async () => {
    const amounts = (d: Detail) => {
      const ton = d.attempts[0]?.facts.ton;
      const lateBounce = ton?.['lateBounce'] as Record<string, unknown> | null | undefined;
      const fx = d['fxRate'] as Record<string, unknown>;
      return [
        d.tonTransfers[0]?.['amountNanoTon'],
        d.tonTransfers[0]?.['feeNanoTon'],
        ton?.['amountNanoTon'],
        lateBounce?.['returnedNanoTon'],
        fx['rate'],
      ];
    };
    const s = await detail(delivered.orderId, support);
    expect(amounts(s)).toEqual([null, null, null, null, null]);
    // The nanoTon values themselves are sentinels for SUPPORT: nowhere in the answer.
    expect(orderLeaks(s, [...SENTINELS, '235000000', RETURN.returnedNanoTon])).toEqual([]);
    expect(s.tonTransfers[0]).toMatchObject({ txHash: delivered.txHash, txLt: delivered.txLt });
    for (const cookie of [operator, owner]) {
      expect(amounts(await detail(delivered.orderId, cookie))).toEqual([
        '235000000',
        '5000',
        '235000000',
        RETURN.returnedNanoTon,
        '40000',
      ]);
    }
  });

  it('a row’s profitTiyin is before any partial refund: total − cost (CR #3, owner 2026-11-29)', async () => {
    const d = await detail(delivered.orderId, owner);
    const listUrl = `${A}/orders?q=${encodeURIComponent(delivered.txHash ?? '')}`;
    const list = await t.request('GET', listUrl, t.spa({ cookie: owner }));
    const row = list.json<{ data: Record<string, unknown>[] }>().data[0];
    const o = await t.db().order.findUniqueOrThrow({
      where: { id: delivered.orderId },
      select: {
        priceTiyin: true,
        discountTiyin: true,
        costCurrency: true,
        costMinor: true,
        fxRate: { select: { pair: true, rate: true } },
      },
    });
    // The money module's profit of the order as sold, with no refund in it.
    const sold = orderGrossProfitTiyin({
      priceTiyin: o.priceTiyin,
      discountTiyin: o.discountTiyin,
      costCurrency: o.costCurrency,
      costMinor: o.costMinor,
      fxPair: o.fxRate.pair,
      rate: o.fxRate.rate,
    });
    expect(d['refundedTiyin']).toBe('150000');
    expect(row?.['profitTiyin']).toBe(sold.toString());
    expect(d['profitTiyin']).toBe(sold.toString());
  });

  it('SUPPORT: cost, profit and the quote cost are null; OWNER and OPERATOR see them', async () => {
    const s = await detail(delivered.orderId, support);
    expect([
      s['costMinor'],
      s['profitTiyin'],
      s.quote['costMinor'],
      s.quote['maxCostMinor'],
    ]).toEqual([null, null, null, null]);
    for (const cookie of [owner, operator]) {
      const d = await detail(delivered.orderId, cookie);
      expect([d['costMinor'], d.quote['costMinor'], d.quote['maxCostMinor']]).toEqual([
        '123456789',
        '123456789',
        '127160493',
      ]);
      expect(typeof d['profitTiyin']).toBe('string');
    }
  });
});
