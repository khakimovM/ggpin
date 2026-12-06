import { randomBytes } from 'node:crypto';
import { TON_NOT_SENT_MARGIN_MS } from '@repo/shared';
import { buildOrdersCatalog, type OrdersCatalog } from '../../orders/__tests__/orders-e2e.fixtures';
import { useAdminE2e } from './admin-e2e.harness';
import {
  SENTINELS,
  ordersUser,
  tonOrder,
  type TonOrder,
  type TransferRow,
} from './admin-read-orders.fixtures';
import { orderLeaks } from './admin-read.scan';
import { checkRead } from './admin-read.schemas';

const A = '/api/v1/admin';
type Detail = Record<string, unknown> & {
  attempts: { facts: { ton: Record<string, unknown> | null } }[];
  tonTransfers: Record<string, unknown>[];
};

const H = (c: string): string => c.repeat(64);

/** A first expiry observation as the worker writes it (`observationJson`, apps/worker ton-expiry). */
const observation = (row: TransferRow) => ({
  transferId: row.id,
  extMsgHash: row.extMsgHash,
  validUntilMs: row.validUntilMs,
  chainTime: Math.floor((row.validUntilMs + TON_NOT_SENT_MARGIN_MS) / 1000) + 1,
  atMs: row.validUntilMs + TON_NOT_SENT_MARGIN_MS,
  seqno: row.seqno,
  lastTxLt: '48123456000001',
});
const observedAt = (row: { validUntilMs: number }): string =>
  new Date(row.validUntilMs + TON_NOT_SENT_MARGIN_MS).toISOString();
const WITNESS = { detail: 'SEQNO_MOVED', witness: 1 };

// The TON states of the order page (S10c, D-78 (9)) in the shapes the worker really writes: a
// witness dispute stops the proof while the transfer is still BROADCAST (the attempt UNKNOWN, the
// order NEEDS_REVIEW ADAPTER_ERROR); a bounce of our own transaction; and, for defence only, an
// EXPIRED transfer that carries a witness conflict (the worker never writes that pair).
describe('admin read: order detail, TON witness and bounce states (real app)', () => {
  const t = useAdminE2e();
  let catalog: OrdersCatalog;
  let owner = '';
  let witness: TonOrder & { row: TransferRow };
  let bounced: TonOrder;
  let expired: TonOrder & { row: TransferRow };
  let late: TonOrder;
  let destination: TonOrder;

  /** The order and the transfer row its facts were written about. */
  async function withRow(
    run: (capture: (row: TransferRow) => void) => Promise<TonOrder>,
  ): Promise<TonOrder & { row: TransferRow }> {
    const seen: { row: TransferRow | null } = { row: null };
    const order = await run((row) => {
      seen.row = row;
    });
    if (seen.row === null) throw new Error('the fixture did not build the facts');
    return { ...order, row: seen.row };
  }

  beforeAll(async () => {
    catalog = await buildOrdersCatalog(t.db(), randomBytes(4).toString('hex'));
    const user = await ordersUser(t.db());
    owner = (await t.login(await t.newAdmin('OWNER'))).cookie;
    witness = await withRow((capture) =>
      tonOrder(t.db(), catalog, user.id, {
        network: 'mainnet',
        transfer: 'BROADCAST',
        ton: (row) => {
          capture(row);
          return { expiry: { first: observation(row) }, witnessConflict: WITNESS };
        },
        end: 'NEEDS_REVIEW',
        reason: 'ADAPTER_ERROR',
      }),
    );
    bounced = await tonOrder(t.db(), catalog, user.id, {
      network: 'mainnet',
      transfer: 'BOUNCED',
      ton: (row) => ({
        bounce: {
          txHash: row.txHash,
          txLt: row.txLt,
          feeNanoTon: '5000',
          returnTxHash: H('b'),
          returnLt: '48123456000011',
          returnedNanoTon: '230000000',
          destinationTxHash: H('c'),
        },
      }),
      end: 'NEEDS_REVIEW',
      reason: 'ADAPTER_ERROR',
    });
    expired = await withRow((capture) =>
      tonOrder(t.db(), catalog, user.id, {
        network: 'testnet',
        transfer: 'EXPIRED',
        ton: (row) => {
          capture(row);
          return { expiry: { first: observation(row) }, witnessConflict: WITNESS };
        },
        end: 'NEEDS_REVIEW',
      }),
    );
  });

  beforeAll(async () => {
    const user = await ordersUser(t.db());
    // ton-late-writes.ts notSentMark: OUR transaction found executed after EXPIRED while a live
    // transfer holds the seqno; the transfer keeps EXPIRED (no edge), the mark ends the late scan.
    late = await tonOrder(t.db(), catalog, user.id, {
      network: 'mainnet',
      transfer: 'EXPIRED',
      ton: () => ({
        late: {
          from: 'EXPIRED',
          outcome: 'SEQNO_HELD',
          via: 'SCAN',
          txHash: H('e'),
          txLt: '48123456000021',
          feeNanoTon: '4700',
        },
      }),
      end: 'NEEDS_REVIEW',
    });
    // ton-late-writes.ts LATE_DESTINATION: the destination of a CONFIRMED transfer aborted it.
    destination = await tonOrder(t.db(), catalog, user.id, {
      network: 'mainnet',
      transfer: 'CONFIRMED',
      ton: () => ({
        lateDestination: {
          verdict: 'DESTINATION_ABORTED',
          destTxHash: H('f'),
          orderStatus: 'DELIVERED',
        },
      }),
      end: 'DELIVERED',
    });
  });

  const detail = async (orderId: string): Promise<Detail> => {
    const url = `${A}/orders/${orderId}`;
    const res = await t.request('GET', url, t.spa({ cookie: owner }));
    checkRead(url, res.statusCode, res.json());
    expect(res.statusCode).toBe(200);
    const body = res.json<{ data: Detail }>().data;
    expect(orderLeaks(body, SENTINELS)).toEqual([]);
    return body;
  };

  it('witness dispute as the worker leaves it: BROADCAST, attempt UNKNOWN, NEEDS_REVIEW ADAPTER_ERROR', async () => {
    const body = await detail(witness.orderId);
    expect([body['status'], body['statusReason']]).toEqual(['NEEDS_REVIEW', 'ADAPTER_ERROR']);
    expect(body.tonTransfers).toEqual([
      expect.objectContaining({
        id: witness.transferId,
        status: 'BROADCAST',
        explorerUrl: null,
        witnessConflict: true,
        lateFact: null,
      }),
    ]);
    expect(body['attempts']).toEqual([expect.objectContaining({ status: 'UNKNOWN' })]);
    // The first observation names this very transfer and message, so it is shown.
    expect(body.attempts[0]?.facts.ton).toMatchObject({
      witnessConflict: true,
      expiry: { seqno: witness.row.seqno, observedAt: observedAt(witness.row) },
      bounce: null,
      lateBounce: null,
    });
    expect(body['refundedTiyin']).toBe('0');
  });

  it('BOUNCED: the bounce of our own transaction on the facts, the explorer link of its tx', async () => {
    const body = await detail(bounced.orderId);
    expect(body.tonTransfers).toEqual([
      expect.objectContaining({
        status: 'BOUNCED',
        txHash: bounced.txHash,
        explorerUrl: `https://tonviewer.com/transaction/${bounced.txHash ?? ''}`,
        witnessConflict: false,
        lateFact: null,
      }),
    ]);
    expect(body.attempts[0]?.facts.ton?.['bounce']).toEqual({
      txHash: bounced.txHash,
      txLt: bounced.txLt,
      returnTxHash: H('b'),
      returnLt: '48123456000011',
      returnedNanoTon: '230000000',
    });
  });

  it('late (SEQNO_HELD): the late scan’s find on the facts, LATE on the transfer', async () => {
    const body = await detail(late.orderId);
    expect(body.tonTransfers[0]).toMatchObject({ status: 'EXPIRED', lateFact: 'LATE' });
    expect(body.attempts[0]?.facts.ton).toMatchObject({
      late: { outcome: 'SEQNO_HELD', txHash: H('e'), txLt: '48123456000021' },
      lateDestination: null,
    });
    expect(JSON.stringify(body.attempts[0]?.facts)).not.toContain('4700');
  });

  it('lateDestination: the verdict and the destination tx, LATE_DESTINATION on the transfer', async () => {
    const body = await detail(destination.orderId);
    expect(body.tonTransfers[0]).toMatchObject({
      status: 'CONFIRMED',
      lateFact: 'LATE_DESTINATION',
    });
    expect(body.attempts[0]?.facts.ton).toMatchObject({
      late: null,
      lateDestination: { verdict: 'DESTINATION_ABORTED', destTxHash: H('f') },
    });
    expect(JSON.stringify(body.attempts[0]?.facts)).not.toContain('orderStatus');
  });

  it('EXPIRED + witness conflict (the worker never writes this pair; defensive): never "not sent"', async () => {
    const body = await detail(expired.orderId);
    expect(body.tonTransfers[0]).toMatchObject({
      status: 'EXPIRED',
      network: 'testnet',
      explorerUrl: null,
      witnessConflict: true,
      lateFact: null,
    });
    expect(body.attempts[0]?.facts.ton).toMatchObject({
      witnessConflict: true,
      expiry: { seqno: expired.row.seqno, observedAt: observedAt(expired.row) },
    });
  });
});
