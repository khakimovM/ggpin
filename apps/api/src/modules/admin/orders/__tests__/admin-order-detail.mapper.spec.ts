import { ADMIN_ORDER_TEXT_LIMITS, AdminOrderDetailResponseSchema } from '@repo/shared';
import { adminReadView } from '../../read/admin-read-view';
import { explorerUrlOf, toAdminOrderDetail } from '../admin-order-detail.mapper';
import type { AdminOrderDetailSource } from '../admin-orders-read.repository';

// docs/04 «Tafsilot» (D-78 (9), (10)): the explorer link follows the transfer's network, the
// witness and late facts are on the transfer, SUPPORT never sees cost or profit.

const T0 = new Date('2026-11-20T10:00:00.000Z');
const OWNER = adminReadView('OWNER');
const H = (c: string): string => c.repeat(64);

/**
 * The chain fields a transfer of `status` may hold (CHECK TonTransfer_chain_fields_check): only a
 * transfer seen on the chain (CONFIRMED, or BOUNCED: the worker's chainFields) has its
 * transaction, fee and confirmation time.
 */
type FixtureStatus = 'CONFIRMED' | 'BOUNCED' | 'EXPIRED';
function chainOf(status: FixtureStatus, txHash: string) {
  return status !== 'EXPIRED'
    ? { status, txHash, txLt: 1n, feeNanoTon: 5_000n, confirmedAt: T0 }
    : { status, txHash: null, txLt: null, feeNanoTon: null, confirmedAt: null };
}

function source(
  network: string,
  response: unknown,
  status: FixtureStatus = 'CONFIRMED',
): AdminOrderDetailSource {
  return {
    id: 'cm00000000000000000order1',
    number: 7,
    createdAt: T0,
    userId: 'cm000000000000000000user1',
    user: { id: 'cm000000000000000000user1', username: 'someone' },
    product: { id: 'cm00000000000000000prod01', slug: 'stars', nameUz: 'Stars' },
    sku: null,
    quantity: 50,
    recipient: { username: 'someone', displayName: 'Some One', photoUrl: 'https://x' },
    priceTiyin: 1_600_000n,
    discountTiyin: 100_000n,
    costCurrency: 'USDT',
    costMinor: 1_000_000n,
    status: 'DELIVERED',
    statusReason: null,
    deliveredAt: T0,
    fxRate: {
      id: 'cm0000000000000000000fx01',
      pair: 'USDT_UZS',
      rate: '12500',
      source: 's',
      createdAt: T0,
    },
    quote: {
      id: 'cm000000000000000000quote',
      priceTiyin: 1_600_000n,
      costMinor: 1_000_000n,
      maxCostMinor: 1_100_000n,
      costCurrency: 'USDT',
      createdAt: T0,
      expiresAt: T0,
    },
    events: [{ from: null, to: 'PAID', actor: 'SYSTEM', note: null, createdAt: T0 }],
    attempts: [
      {
        id: 'cm0000000000000000attempt',
        attemptNo: 1,
        adapter: 'FRAGMENT',
        status: 'CONFIRMED',
        externalRef: 'ref',
        error: null,
        response,
        createdAt: T0,
        tonTransfer: {
          id: 'cm00000000000000transfer1',
          attemptId: 'cm0000000000000000attempt',
          network,
          walletAddress: `0:${H('1')}`,
          toAddress: `0:${H('2')}`,
          amountNanoTon: 235_000_000n,
          seqno: 41,
          validUntil: T0,
          extMsgHash: H('3'),
          ...chainOf(status, H('4')),
          createdAt: T0,
        },
      },
    ],
  } as AdminOrderDetailSource;
}

const extras = { ledger: [], refundedTiyin: 300_000n, notes: [] };

type SourceAttempt = AdminOrderDetailSource['attempts'][number];

/** A second attempt with its own transfer, ids and facts apart from the first one's. */
function secondAttempt(
  first: SourceAttempt,
  status: 'CONFIRMED' | 'EXPIRED',
  response: unknown,
): SourceAttempt {
  const transfer = first.tonTransfer;
  if (transfer === null) throw new Error('the fixture attempt has a transfer');
  return {
    ...first,
    id: 'cm000000000000000attempt2',
    attemptNo: 2,
    response,
    tonTransfer: {
      ...transfer,
      id: 'cm00000000000000transfer2',
      attemptId: 'cm000000000000000attempt2',
      seqno: 42,
      extMsgHash: H('5'),
      ...chainOf(status, H('6')),
    },
  } as SourceAttempt;
}

/** Two attempts, newest first as the repository reads them. */
function twoAttempts(
  firstStatus: 'CONFIRMED' | 'EXPIRED',
  first: unknown,
  secondStatus: 'CONFIRMED' | 'EXPIRED',
  second: unknown,
): AdminOrderDetailSource {
  const order = source('mainnet', first, firstStatus);
  const [one] = order.attempts;
  if (one === undefined) throw new Error('the fixture has one attempt');
  return { ...order, attempts: [secondAttempt(one, secondStatus, second), one] };
}

describe('toAdminOrderDetail', () => {
  it('explorer link by network; none without a transaction', () => {
    expect(explorerUrlOf('mainnet', H('a'))).toBe(`https://tonviewer.com/transaction/${H('a')}`);
    expect(explorerUrlOf('testnet', H('a'))).toBe(
      `https://testnet.tonviewer.com/transaction/${H('a')}`,
    );
    expect(explorerUrlOf('mainnet', null)).toBeNull();
    const detail = toAdminOrderDetail(source('testnet', null), extras, adminReadView('OWNER'));
    expect(detail.tonTransfers[0]?.explorerUrl).toContain('https://testnet.tonviewer.com/');
  });

  it('an EXPIRED transfer with a witness conflict says so; the late fact is named (worker never writes this pair; defensive)', () => {
    const response = { ton: { witnessConflict: { detail: 'FOUND' }, late: { from: 'EXPIRED' } } };
    const detail = toAdminOrderDetail(
      source('mainnet', response, 'EXPIRED'),
      extras,
      adminReadView('OWNER'),
    );
    expect(detail.tonTransfers[0]).toMatchObject({ status: 'EXPIRED', txHash: null });
    expect(detail.tonTransfers[0]).toMatchObject({ witnessConflict: true, lateFact: 'LATE' });
    expect(detail.attempts[0]?.facts.ton?.witnessConflict).toBe(true);
    expect(detail.refundedTiyin).toBe('300000');
    expect(AdminOrderDetailResponseSchema.parse(detail)).toEqual(detail);
  });

  it('two attempts: each transfer carries its OWN attempt’s late fact and witness (no mixing)', () => {
    const late = { ton: { late: { from: 'EXPIRED' }, witnessConflict: { detail: 'FOUND' } } };
    const bounce = {
      ton: {
        lateBounce: {
          txHash: H('6'),
          txLt: '1',
          returnTxHash: H('7'),
          returnLt: '2',
          returnedNanoTon: '230000000',
        },
      },
    };
    const detail = toAdminOrderDetail(
      twoAttempts('EXPIRED', late, 'CONFIRMED', bounce),
      extras,
      OWNER,
    );
    expect(detail.attempts.map((a) => [a.id, a.attemptNo])).toEqual([
      ['cm0000000000000000attempt', 1],
      ['cm000000000000000attempt2', 2],
    ]);
    expect(
      detail.tonTransfers.map((t) => [t.id, t.attemptId, t.status, t.lateFact, t.witnessConflict]),
    ).toEqual([
      ['cm00000000000000transfer1', 'cm0000000000000000attempt', 'EXPIRED', 'LATE', true],
      ['cm00000000000000transfer2', 'cm000000000000000attempt2', 'CONFIRMED', 'LATE_BOUNCE', false],
    ]);
    expect(detail.attempts[0]?.facts.ton?.lateBounce).toBeNull();
    expect(detail.attempts[1]?.facts.ton?.lateBounce?.txHash).toBe(H('6'));
    expect(AdminOrderDetailResponseSchema.parse(detail)).toEqual(detail);

    // The facts the other way round: the late one on the newer attempt.
    const swapped = toAdminOrderDetail(
      twoAttempts('CONFIRMED', bounce, 'EXPIRED', late),
      extras,
      OWNER,
    );
    expect(swapped.tonTransfers.map((t) => [t.attemptId, t.lateFact, t.witnessConflict])).toEqual([
      ['cm0000000000000000attempt', 'LATE_BOUNCE', false],
      ['cm000000000000000attempt2', 'LATE', true],
    ]);
    expect(swapped.attempts[1]?.facts.ton?.lateBounce).toBeNull();
  });

  it('free text is scrubbed of secrets and cut to the schema limit (SA #4)', () => {
    const order = source('mainnet', null);
    const [one] = order.attempts;
    if (one === undefined) throw new Error('the fixture has one attempt');
    const leaky: AdminOrderDetailSource = {
      ...order,
      events: [
        {
          from: null,
          to: 'PAID',
          actor: `admin Authorization: Bearer sk_live_ACTOR ${'a'.repeat(500)}`,
          note: `retry Authorization: Bearer sk_live_NOTE ${'n'.repeat(5_000)}`,
          createdAt: T0,
        },
      ],
      attempts: [
        {
          ...one,
          externalRef: `ref Authorization: Bearer sk_live_EXTREF ${'x'.repeat(1_000)}`,
          error: `HTTP 500 Authorization: Bearer sk_live_ERROR ${'e'.repeat(9_000)}`,
        },
      ],
    };
    const detail = toAdminOrderDetail(leaky, extras, OWNER);
    const text = JSON.stringify(detail);
    expect(text).not.toContain('sk_live_NOTE');
    expect(text).not.toContain('sk_live_ERROR');
    // SA I-3: the attempt's externalRef and the event's actor are free text too.
    expect(text).not.toContain('sk_live_EXTREF');
    expect(text).not.toContain('sk_live_ACTOR');
    expect(detail.attempts[0]?.externalRef?.length).toBeLessThanOrEqual(
      ADMIN_ORDER_TEXT_LIMITS.externalRef,
    );
    expect(detail.events[0]?.actor.length).toBeLessThanOrEqual(ADMIN_ORDER_TEXT_LIMITS.actor);
    expect(detail.attempts[0]?.error?.length).toBeLessThanOrEqual(ADMIN_ORDER_TEXT_LIMITS.error);
    expect(detail.events[0]?.note?.length).toBeLessThanOrEqual(ADMIN_ORDER_TEXT_LIMITS.note);
    expect(detail.attempts[0]?.error).toMatch(/\[Truncated\]$/);
    expect(AdminOrderDetailResponseSchema.parse(detail)).toEqual(detail);
  });

  it('SUPPORT: TON amounts and the FX rate are null; OWNER and OPERATOR never get null (SA #1)', () => {
    const bounce = {
      ton: {
        bounce: {
          txHash: H('4'),
          txLt: '1',
          returnTxHash: H('7'),
          returnLt: '2',
          returnedNanoTon: '230000000',
        },
      },
    };
    // The bounce fact sits on a BOUNCED transfer, which carries its fee like a CONFIRMED one.
    const confirmed = (role: 'OWNER' | 'OPERATOR' | 'SUPPORT') =>
      toAdminOrderDetail(source('mainnet', bounce, 'BOUNCED'), extras, adminReadView(role));
    const amounts = (d: ReturnType<typeof confirmed>) => [
      d.tonTransfers[0]?.amountNanoTon,
      d.tonTransfers[0]?.feeNanoTon,
      d.attempts[0]?.facts.ton?.amountNanoTon,
      d.attempts[0]?.facts.ton?.bounce?.returnedNanoTon,
      d.fxRate.rate,
    ];
    const support = confirmed('SUPPORT');
    expect(amounts(support)).toEqual([null, null, null, null, null]);
    // What stays: the chain identity of the transfer and the rest of the FX snapshot.
    expect(support.tonTransfers[0]).toMatchObject({
      txHash: H('4'),
      toAddress: `0:${H('2')}`,
      explorerUrl: `https://tonviewer.com/transaction/${H('4')}`,
    });
    expect(support.fxRate).toMatchObject({ pair: 'USDT_UZS', source: 's' });
    expect(AdminOrderDetailResponseSchema.parse(support)).toEqual(support);
    for (const role of ['OWNER', 'OPERATOR'] as const) {
      expect([role, ...amounts(confirmed(role))]).toEqual([
        role,
        '235000000',
        '5000',
        '235000000',
        '230000000',
        '12500',
      ]);
    }
  });

  it('SUPPORT: cost, profit and the quote cost are null; OWNER and OPERATOR see them', () => {
    const support = toAdminOrderDetail(source('mainnet', null), extras, adminReadView('SUPPORT'));
    expect([support.costMinor, support.profitTiyin]).toEqual([null, null]);
    expect([support.quote.costMinor, support.quote.maxCostMinor]).toEqual([null, null]);
    expect(AdminOrderDetailResponseSchema.parse(support)).toEqual(support);
    for (const role of ['OWNER', 'OPERATOR'] as const) {
      const d = toAdminOrderDetail(source('mainnet', null), extras, adminReadView(role));
      expect([d.costMinor, d.profitTiyin, d.quote.costMinor, d.quote.maxCostMinor]).toEqual([
        '1000000',
        '250000',
        '1000000',
        '1100000',
      ]);
    }
  });
});
