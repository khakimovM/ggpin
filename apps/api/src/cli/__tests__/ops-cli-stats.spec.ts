import { CLOCK } from '../../common/clock/clock';
import { BetaStatsService, type BetaStats } from '../../modules/ops-stats/beta-stats.service';
import { statsPeriod } from '../stats-period';
import { runFake } from './fake-cli';

// stats:beta without a database: the period flags, and that the output is aggregates only.

const NOW = new Date('2026-12-08T12:00:00.000Z'); // 17:00 in Tashkent
const none = { days: undefined, from: undefined, to: undefined };

describe('statsPeriod', () => {
  it('default: the last 7 Tashkent days, today included, up to now', () => {
    expect(statsPeriod(none, NOW)).toEqual({
      from: new Date('2026-12-01T19:00:00.000Z'), // 2026-12-02 00:00 Tashkent
      to: NOW,
    });
  });

  it('--days 1 is today from Tashkent midnight', () => {
    expect(statsPeriod({ ...none, days: '1' }, NOW).from).toEqual(
      new Date('2026-12-07T19:00:00.000Z'),
    );
  });

  it('dates are whole Tashkent days, --to inclusive; instants are taken as they are', () => {
    expect(statsPeriod({ ...none, from: '2026-12-01', to: '2026-12-07' }, NOW)).toEqual({
      from: new Date('2026-11-30T19:00:00.000Z'),
      to: new Date('2026-12-07T19:00:00.000Z'),
    });
    expect(
      statsPeriod({ ...none, from: '2026-12-01T00:00:00+05:00', to: '2026-12-01T10:30Z' }, NOW),
    ).toEqual({
      from: new Date('2026-11-30T19:00:00.000Z'),
      to: new Date('2026-12-01T10:30:00.000Z'),
    });
    expect(
      statsPeriod({ ...none, from: '2024-02-29T23:59:59.999Z', to: '2024-03-01T00:00Z' }, NOW),
    ).toEqual({
      from: new Date('2024-02-29T23:59:59.999Z'),
      to: new Date('2024-03-01T00:00:00.000Z'),
    });
  });

  it.each([
    [{ ...none, days: '0' }, /--days/],
    [{ ...none, days: '401' }, /--days/],
    [{ ...none, days: '7.5' }, /--days/],
    [{ ...none, days: '7', from: '2026-12-01', to: '2026-12-02' }, /not both/],
    [{ ...none, from: '2026-12-01' }, /go together/],
    [{ ...none, from: '2026-02-30', to: '2026-03-02' }, /--from/],
    [{ ...none, from: '2026-12-01T10:00', to: '2026-12-02' }, /--from/],
    // Instants are checked field by field, not rolled over by Date.parse.
    [{ ...none, from: '2026-02-30T00:00Z', to: '2026-03-02' }, /--from/],
    [{ ...none, from: '2026-12-01', to: '2026-12-01T24:00Z' }, /--to/],
    [{ ...none, from: '2026-12-01T23:60Z', to: '2026-12-02' }, /--from/],
    [{ ...none, from: '2026-12-01T10:00:60Z', to: '2026-12-02' }, /--from/],
    [{ ...none, from: '2026-12-01T10:00+15:00', to: '2026-12-02' }, /--from/],
    [{ ...none, from: '2026-13-01T10:00Z', to: '2026-12-02' }, /--from/],
    [{ ...none, from: '2026-12-05', to: '2026-12-01' }, /before/],
    [{ ...none, from: '2025-01-01', to: '2026-12-01' }, /longer/],
  ])('refuses %j', (flags, message) => {
    expect(() => statsPeriod(flags, NOW)).toThrow(message);
  });
});

const STATS: BetaStats = {
  period: { from: new Date('2026-12-01T19:00:00.000Z'), to: NOW },
  cohort: {
    total: 2,
    buyers: 1,
    deliveredInSla: 1,
    deliveredLate: 0,
    pendingSla: 1,
    mayEnterReview: 1,
    avgSec: 3,
    p50Sec: 3,
    p95Sec: 3,
  },
  byStatus: { DELIVERED: 1, PROCESSING: 1 },
  everEntered: { NEEDS_REVIEW: 0 },
  rates: { delivery: '50.00%', review: '0.00%', failed: '0.00%', refunded: '0.00%', held: '0.00%' },
  gates: {
    minOrders: 'SHORT',
    delivery: 'PENDING',
    review: 'PENDING',
    verdict: 'NOT_ENOUGH_ORDERS',
  },
  loss: {
    orders: 1,
    lossOrders: 0,
    lossTiyin: 0n,
    profitTiyin: 27_000_050n,
    unpriced: 0,
    rate: '0.00%',
  },
  topups: {
    intents: { PAID: { count: 1, sumTiyin: 2_012_300n } },
    successRate: '100.00%',
    confirmed: { count: 1, sumTiyin: 2_012_300n },
    cancelled: { count: 0, sumTiyin: 0n },
    reviewsOpened: 0,
  },
  ledger: { PURCHASE: { count: 2, sumTiyin: -3_200_000n } },
  ledgerNetTiyin: -3_200_000n,
};

function services() {
  const report = jest.fn().mockResolvedValue(STATS);
  const map = new Map<unknown, unknown>([
    [BetaStatsService, { report }],
    [CLOCK, { now: () => NOW }],
  ]);
  return { report, map };
}

describe('stats:beta (no database)', () => {
  it('passes the period and the clock to the service and prints key=value lines', async () => {
    const s = services();
    const r = await runFake(['stats:beta', '--days', '7'], s.map);
    expect(r.code).toBe(0);
    expect(s.report).toHaveBeenCalledWith(STATS.period, NOW);
    expect(r.out).toEqual(
      expect.arrayContaining([
        'orders.total=2',
        'orders.now.PROCESSING=1',
        'delivery.rate=50.00%',
        'delivery.avgSec=3',
        'profit.gross=270000.5 UZS',
        'topup.intents.PAID.amount=20123 UZS',
        'ledger.PURCHASE.sum=-32000 UZS',
        'ledger.net=-32000 UZS',
        'gate.verdict=NOT_ENOUGH_ORDERS',
      ]),
    );
    expect(r.err).toEqual([]);
  });

  it('a bad flag is a usage error and reads nothing', async () => {
    const s = services();
    const r = await runFake(['stats:beta', '--user', 'x'], s.map);
    expect(r.code).toBe(2);
    expect(s.report).not.toHaveBeenCalled();
  });
});
