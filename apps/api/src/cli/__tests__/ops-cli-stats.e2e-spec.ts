import { orderGrossProfitTiyin, parseSignedMajor } from '@repo/shared';
import { BETA_DELIVERY_SLA_MS } from '../../modules/ops-stats/beta-gates';
import {
  BetaStatsRepository,
  type StatsPeriod,
} from '../../modules/ops-stats/beta-stats.repository';
import { LOSS_PRICE, PRICE, TOPUP_TIYIN, buildOrders, buildTopups } from './beta-stats.fixtures';
import { useOpsE2e } from './ops-e2e.harness';

// stats:beta on the real database (K10, D-73 (13)). The report covers the whole shop, and the
// shared *_test database holds other suites' rows, so the figures are checked as DELTAS over one
// fixed window: the same window is read before and after this file's rows are written; jest runs
// the suites in band, so nothing else writes in between. The window is wide around the database
// clock (which the WSL VM steps back by seconds, memory note "wsl-clock-jumps").

const t = useOpsE2e();
const HOUR = 3_600_000;

type Fields = Record<string, string>;

function fields(out: readonly string[]): Fields {
  const all: Fields = {};
  for (const line of out) {
    const at = line.indexOf('=');
    if (at > 0) all[line.slice(0, at)] = line.slice(at + 1);
  }
  return all;
}

const num = (f: Fields, key: string): number => Number(f[key] ?? 'NaN');
const tiyin = (f: Fields, key: string): bigint =>
  parseSignedMajor('UZS', (f[key] ?? 'x').replace(/ UZS$/, ''));

let window: StatsPeriod;
let before: Fields;
let after: Fields;
let out: string[];
let orders: Awaited<ReturnType<typeof buildOrders>>;
let topups: Awaited<ReturnType<typeof buildTopups>>;
let writesBefore: { ledger: number; audit: number; events: number };

const argv = () => [
  'stats:beta',
  '--from',
  window.from.toISOString(),
  '--to',
  window.to.toISOString(),
];

const writes = async () => ({
  ledger: await t.db().ledgerEntry.count(),
  audit: await t.db().auditLog.count(),
  events: await t.db().orderEvent.count(),
});

beforeAll(async () => {
  const rows = await t.db().$queryRaw<{ now: Date }[]>`SELECT now() AS "now"`;
  const now = rows[0]?.now ?? new Date();
  window = { from: new Date(now.getTime() - HOUR), to: new Date(now.getTime() + HOUR) };
  const first = await t.run(argv());
  expect(first.code).toBe(0);
  before = fields(first.out);
  orders = await buildOrders(t);
  topups = await buildTopups(t);
  writesBefore = await writes();
  const second = await t.run(argv());
  expect(second.err).toEqual([]);
  expect(second.code).toBe(0);
  out = second.out;
  after = fields(second.out);
}, 120_000);

const delta = (key: string): number => num(after, key) - num(before, key);
const deltaTiyin = (key: string): bigint => tiyin(after, key) - tiyin(before, key);

describe('stats:beta (real database)', () => {
  it('prints the window it read', () => {
    expect(after['period.from']).toBe(window.from.toISOString());
    expect(after['period.to']).toBe(window.to.toISOString());
  });

  it('orders: total, buyers, current status and ever-entered states', () => {
    expect(delta('orders.total')).toBe(7);
    expect(delta('orders.buyers')).toBe(2);
    expect(delta('orders.now.DELIVERED')).toBe(3);
    expect(delta('orders.now.REFUNDED')).toBe(1);
    expect(delta('orders.now.HELD')).toBe(1);
    expect(delta('orders.now.PROCESSING')).toBe(1);
    expect(delta('orders.now.CANCELLED')).toBe(1);
    expect(delta('orders.now.NEEDS_REVIEW')).toBe(0);
    expect(delta('orders.ever.PAID')).toBe(7);
    expect(delta('orders.ever.DELIVERED')).toBe(3);
    expect(delta('orders.ever.NEEDS_REVIEW')).toBe(1); // entered once, delivered since
    expect(delta('orders.ever.FAILED')).toBe(1);
    expect(delta('orders.ever.REFUNDED')).toBe(1);
    expect(delta('orders.ever.HELD')).toBe(1);
  });

  it('delivery: within 24 h, the open young orders pending; times from the DB stamps', () => {
    expect(delta('delivery.inSla')).toBe(3);
    expect(delta('delivery.late')).toBe(0);
    expect(delta('delivery.pending')).toBe(2); // HELD + PROCESSING (CANCELLED cannot deliver)
    expect(after['delivery.avgSec']).toMatch(/^-?\d+$/);
    expect(after['delivery.rate']).toMatch(/^\d+\.\d{2}%$/);
  });

  it('loss and profit: through money-pricing, one delivered order sold below cost', async () => {
    // The reviewed order is priced on the TON catalog of the order fixtures: its profit is read
    // from its own row (the 12 500 so'm USDT orders are fixed: +350 000 and -250 000 tiyin).
    const reviewed = await t.db().order.findUniqueOrThrow({
      where: { id: orders.orderIds[2] ?? '' },
      select: {
        priceTiyin: true,
        discountTiyin: true,
        costCurrency: true,
        costMinor: true,
        fxRate: { select: { pair: true, rate: true } },
      },
    });
    const third = orderGrossProfitTiyin({
      ...reviewed,
      fxPair: reviewed.fxRate.pair,
      rate: reviewed.fxRate.rate,
    });
    const losses = [LOSS_PRICE - 1_250_000n, third].filter((p) => p < 0n);
    expect(delta('loss.delivered')).toBe(3);
    expect(delta('loss.orders')).toBe(losses.length);
    expect(deltaTiyin('loss.amount')).toBe(-losses.reduce((sum, p) => sum + p, 0n));
    expect(deltaTiyin('profit.gross')).toBe(PRICE - 1_250_000n + (LOSS_PRICE - 1_250_000n) + third);
    expect(delta('loss.unpriced')).toBe(0);
  });

  it('top-ups and payment reviews of the period', () => {
    expect(delta('topup.intents.PAID.count')).toBe(1);
    expect(deltaTiyin('topup.intents.PAID.amount')).toBe(TOPUP_TIYIN);
    expect(delta('topup.intents.EXPIRED.count')).toBe(1);
    expect(delta('topup.intents.CANCELLED.count')).toBe(1);
    expect(delta('topup.confirmed.count')).toBe(1);
    expect(deltaTiyin('topup.confirmed.amount')).toBe(TOPUP_TIYIN);
    expect(delta('topup.reviewsOpened')).toBe(1);
    expect(after['topup.successRate']).toMatch(/^\d+\.\d{2}%$/);
  });

  it('ledger: per-kind counts and sums, and the net', () => {
    expect(delta('ledger.PURCHASE.count')).toBe(7);
    expect(deltaTiyin('ledger.PURCHASE.sum')).toBe(-(6n * PRICE + LOSS_PRICE));
    expect(delta('ledger.REFUND.count')).toBe(1);
    expect(deltaTiyin('ledger.REFUND.sum')).toBe(PRICE);
    expect(delta('ledger.TOPUP.count')).toBe(1);
    expect(deltaTiyin('ledger.TOPUP.sum')).toBe(TOPUP_TIYIN);
    expect(deltaTiyin('ledger.net')).toBe(TOPUP_TIYIN - 6n * PRICE - LOSS_PRICE + PRICE);
  });

  it('gates are printed with a verdict', () => {
    expect(after['gate.minOrders']).toMatch(/^(PASS|SHORT)$/);
    expect(after['gate.verdict']).toMatch(/^(PASS|FAIL|PENDING|NOT_ENOUGH_ORDERS)$/);
  });

  it('no personal data: every line is an aggregate, no id, telegram id, PAN or name', async () => {
    const value =
      /^(-|-?\d+|\d+\.\d{2}%|-?\d+(\.\d{1,2})? UZS|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z|PASS|FAIL|PENDING|NO_DATA|SHORT|NOT_ENOUGH_ORDERS)$/;
    for (const line of out) expect(line).toMatch(/^[A-Za-z0-9_.]+=/);
    for (const v of Object.values(after)) expect(v).toMatch(value);
    const users = await t.db().user.findMany({
      where: { id: { in: [...orders.userIds, topups.userId] } },
      select: { id: true, telegramId: true, referralCode: true },
    });
    const secrets = [
      ...orders.orderIds,
      ...topups.ids,
      topups.pan,
      ...users.flatMap((u) => [u.id, u.telegramId.toString(), u.referralCode]),
    ];
    const text = out.join('\n');
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).not.toMatch(/Payer|beta_someone|Beta One/);
  });

  it('read-only: the run wrote nothing', async () => {
    await t.run(argv());
    expect(await writes()).toEqual(writesBefore);
  });
});

describe('BetaStatsRepository (real database): the SLA edge', () => {
  const snap = (slaMs: number, now: Date) =>
    t
      .app()
      .get(BetaStatsRepository)
      .snapshot({ period: window, now, slaMs, onDelivered: () => undefined });

  it('the SLA is compared with the database stamps, to the millisecond', async () => {
    const zero = await snap(0, new Date());
    const day = await snap(BETA_DELIVERY_SLA_MS, new Date());
    const delivered = await t.db().order.findMany({
      where: { createdAt: { gte: window.from, lt: window.to }, deliveredAt: { not: null } },
      select: { createdAt: true, deliveredAt: true },
    });
    const lateAfter = (slaMs: number) =>
      delivered.filter((o) => (o.deliveredAt?.getTime() ?? 0) > o.createdAt.getTime() + slaMs)
        .length;
    expect(delivered.length).toBeGreaterThanOrEqual(3);
    expect(zero.cohort.deliveredLate).toBe(lateAfter(0));
    expect(zero.cohort.deliveredInSla).toBe(delivered.length - lateAfter(0));
    expect(day.cohort.deliveredLate).toBe(lateAfter(BETA_DELIVERY_SLA_MS));
    expect(day.cohort.deliveredInSla).toBe(delivered.length - lateAfter(BETA_DELIVERY_SLA_MS));
  });

  it('two days later no open order of the window is pending any more', async () => {
    const later = await snap(BETA_DELIVERY_SLA_MS, new Date(window.to.getTime() + 48 * HOUR));
    expect(later.cohort.pendingSla).toBe(0);
    expect(later.cohort.mayEnterReview).toBeGreaterThanOrEqual(2);
  });
});
