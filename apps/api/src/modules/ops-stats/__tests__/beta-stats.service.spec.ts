import { BETA_DELIVERY_SLA_MS } from '../beta-gates';
import type {
  BetaStatsRepository,
  DeliveredMoneyRow,
  SnapshotInput,
  StatsSnapshot,
} from '../beta-stats.repository';
import { BetaStatsService, foldDelivered, type LossTally } from '../beta-stats.service';

// The service without a database: what it asks the repository for, and how it folds the snapshot
// into rates, gates, the loss tally and the per-kind sums (BigInt throughout).

const PERIOD = {
  from: new Date('2026-12-01T19:00:00.000Z'),
  to: new Date('2026-12-08T19:00:00.000Z'),
};
const NOW = new Date('2026-12-08T12:00:00.000Z');
const USDT = { pair: 'USDT_UZS', rate: '12500' };

/** 1 USDT of cost = 1 250 000 tiyin at 12 500. */
const row = (id: string, priceTiyin: bigint, discountTiyin = 0n, fx = USDT): DeliveredMoneyRow => ({
  id,
  createdAt: NOW,
  priceTiyin,
  discountTiyin,
  costCurrency: 'USDT',
  costMinor: 1_000_000n,
  fxRate: fx,
});

const SNAPSHOT: StatsSnapshot = {
  cohort: {
    total: 4,
    buyers: 3,
    deliveredInSla: 3,
    deliveredLate: 0,
    pendingSla: 0,
    mayEnterReview: 0,
    avgSec: 42,
    p50Sec: 40,
    p95Sec: 60,
  },
  byStatus: [
    { key: 'DELIVERED', count: 3, sumTiyin: 0n },
    { key: 'REFUNDED', count: 1, sumTiyin: 0n },
  ],
  everEntered: [
    { key: 'PAID', count: 4, sumTiyin: 0n },
    { key: 'DELIVERED', count: 3, sumTiyin: 0n },
    { key: 'NEEDS_REVIEW', count: 1, sumTiyin: 0n },
    { key: 'FAILED', count: 1, sumTiyin: 0n },
    { key: 'REFUNDED', count: 1, sumTiyin: 0n },
  ],
  intents: [
    { key: 'PAID', count: 3, sumTiyin: 6_036_900n },
    { key: 'EXPIRED', count: 1, sumTiyin: 1_000_100n },
    { key: 'PENDING', count: 5, sumTiyin: 9n },
  ],
  paymentsConfirmed: { key: 'CONFIRMED', count: 3, sumTiyin: 6_036_900n },
  paymentsCancelled: { key: 'CANCELLED', count: 0, sumTiyin: 0n },
  reviewsOpened: 2,
  ledger: [
    { key: 'TOPUP', count: 3, sumTiyin: 6_036_900n },
    { key: 'PURCHASE', count: 4, sumTiyin: -6_000_000n },
    { key: 'REFUND', count: 1, sumTiyin: 1_500_000n },
  ],
};

function service(rows: readonly DeliveredMoneyRow[][]) {
  const snapshot = jest.fn((input: SnapshotInput) => {
    for (const batch of rows) input.onDelivered(batch);
    return Promise.resolve(SNAPSHOT);
  });
  const svc = new BetaStatsService({ snapshot } as unknown as BetaStatsRepository);
  return { svc, snapshot };
}

describe('BetaStatsService.report', () => {
  it('asks for one snapshot of the period with the 24 h SLA and the given now', async () => {
    const { svc, snapshot } = service([]);
    await svc.report(PERIOD, NOW);
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(snapshot.mock.calls[0]?.[0]).toMatchObject({
      period: PERIOD,
      now: NOW,
      slaMs: BETA_DELIVERY_SLA_MS,
    });
    expect(BETA_DELIVERY_SLA_MS).toBe(86_400_000);
  });

  it('rates over every order of the period; every status and kind present, zeros included', async () => {
    const { svc } = service([]);
    const s = await svc.report(PERIOD, NOW);
    expect(s.rates).toEqual({
      delivery: '75.00%',
      review: '25.00%',
      failed: '25.00%',
      refunded: '25.00%',
      held: '0.00%',
    });
    expect(s.byStatus).toMatchObject({ DELIVERED: 3, REFUNDED: 1, PAID: 0, NEEDS_REVIEW: 0 });
    expect(Object.keys(s.byStatus)).toHaveLength(9);
    expect(s.everEntered.HELD).toBe(0);
    expect(s.gates).toEqual({
      minOrders: 'SHORT',
      delivery: 'FAIL',
      review: 'FAIL',
      verdict: 'FAIL',
    });
  });

  it('top-ups: success = PAID of the decided intents (PENDING left out); ledger sums and net', async () => {
    const { svc } = service([]);
    const s = await svc.report(PERIOD, NOW);
    expect(s.topups.successRate).toBe('75.00%');
    expect(s.topups.intents.CANCELLED).toEqual({ count: 0, sumTiyin: 0n });
    expect(s.topups.confirmed).toEqual({ count: 3, sumTiyin: 6_036_900n });
    expect(s.topups.reviewsOpened).toBe(2);
    expect(s.ledger.ADJUSTMENT).toEqual({ count: 0, sumTiyin: 0n });
    expect(s.ledger.PURCHASE?.sumTiyin).toBe(-6_000_000n);
    expect(s.ledgerNetTiyin).toBe(6_036_900n - 6_000_000n + 1_500_000n);
    expect(Object.keys(s.ledger)).toHaveLength(8);
  });

  it('loss: profit through money-pricing over every batch; a loss row and an unpriced row counted', async () => {
    const { svc } = service([
      [row('a', 1_600_000n, 80_000n), row('b', 1_000_000n)],
      [row('c', 1_250_000n), row('d', 2_000_000n, 0n, { pair: 'TON_UZS', rate: '30000' })],
    ]);
    const s = await svc.report(PERIOD, NOW);
    expect(s.loss).toEqual({
      orders: 4,
      lossOrders: 1,
      lossTiyin: 250_000n,
      // a: 1 520 000 - 1 250 000 = 270 000; b: -250 000; c: 0 (no loss); d: unpriced.
      profitTiyin: 20_000n,
      unpriced: 1,
      rate: '25.00%',
    });
  });
});

describe('foldDelivered', () => {
  it('break-even is not a loss; tally is BigInt', () => {
    const tally: LossTally = {
      orders: 0,
      lossOrders: 0,
      lossTiyin: 0n,
      profitTiyin: 0n,
      unpriced: 0,
    };
    foldDelivered(tally, [row('x', 1_250_000n)]);
    expect(tally).toEqual({
      orders: 1,
      lossOrders: 0,
      lossTiyin: 0n,
      profitTiyin: 0n,
      unpriced: 0,
    });
  });
  it('only the formula refusal (MoneyError) is unpriced; any other error stops the report', () => {
    const tally: LossTally = {
      orders: 0,
      lossOrders: 0,
      lossTiyin: 0n,
      profitTiyin: 0n,
      unpriced: 0,
    };
    const broken: DeliveredMoneyRow = {
      ...row('y', 1_250_000n),
      get fxRate(): never {
        throw new TypeError('a bug, not a price');
      },
    };
    expect(() => foldDelivered(tally, [broken])).toThrow(TypeError);
    foldDelivered(tally, [row('z', 1_250_000n, 0n, { pair: 'USDT_UZS', rate: 'abc' })]);
    expect(tally.unpriced).toBe(1);
  });
});
