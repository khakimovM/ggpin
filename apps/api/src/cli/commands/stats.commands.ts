import { CLOCK, type Clock } from '../../common/clock/clock';
import { BETA_MIN_ORDERS } from '../../modules/ops-stats/beta-gates';
import {
  BetaStatsService,
  type BetaStats,
  type CountSum,
} from '../../modules/ops-stats/beta-stats.service';
import { STATS_DEFAULT_DAYS, STATS_MAX_DAYS, statsPeriod } from '../stats-period';
import { money, parse, report, text, type CliCommand, type CliContext } from './command';

const USAGE =
  `stats:beta [--days <1..${String(STATS_MAX_DAYS)}> | --from <date|instant> --to <date|instant>]\n` +
  '   Read-only closed-beta numbers (D-73 (13), docs/11 phase 11) for orders CREATED in the period\n' +
  `   (default --days ${String(STATS_DEFAULT_DAYS)}: the last N Tashkent days, today included). A date is a whole\n` +
  '   Tashkent day (--to inclusive); an instant needs a zone (Z or +05:00), --to exclusive.\n' +
  '   Gates: delivered within 24 h >= 99%, ever NEEDS_REVIEW < 0.5%,\n' +
  `   at least ${String(BETA_MIN_ORDERS)} orders. PENDING: orders younger than 24 h or still open can change it.\n` +
  '   Prints aggregates only (counts, rates, sums): no ids, users, recipients, cards or hashes.';

const sum = (row: CountSum | undefined) => money(row?.sumTiyin ?? 0n);

function printOrders(ctx: CliContext, s: BetaStats): void {
  const c = s.cohort;
  report(ctx, {
    'period.from': s.period.from.toISOString(),
    'period.to': s.period.to.toISOString(),
    'orders.total': c.total,
    'orders.buyers': c.buyers,
  });
  for (const [status, count] of Object.entries(s.byStatus)) {
    report(ctx, { [`orders.now.${status}`]: count });
  }
  for (const [status, count] of Object.entries(s.everEntered)) {
    report(ctx, { [`orders.ever.${status}`]: count });
  }
  report(ctx, {
    'delivery.inSla': c.deliveredInSla,
    'delivery.late': c.deliveredLate,
    'delivery.pending': c.pendingSla,
    'delivery.rate': s.rates.delivery,
    'delivery.avgSec': c.avgSec,
    'delivery.p50Sec': c.p50Sec,
    'delivery.p95Sec': c.p95Sec,
    'review.rate': s.rates.review,
    'failed.rate': s.rates.failed,
    'refunded.rate': s.rates.refunded,
    'held.rate': s.rates.held,
    'loss.delivered': s.loss.orders,
    'loss.orders': s.loss.lossOrders,
    'loss.rate': s.loss.rate,
    'loss.amount': money(s.loss.lossTiyin),
    'loss.unpriced': s.loss.unpriced,
    'profit.gross': money(s.loss.profitTiyin),
  });
}

function printMoney(ctx: CliContext, s: BetaStats): void {
  const t = s.topups;
  for (const [status, row] of Object.entries(t.intents)) {
    report(ctx, {
      [`topup.intents.${status}.count`]: row.count,
      [`topup.intents.${status}.amount`]: sum(row),
    });
  }
  report(ctx, {
    'topup.successRate': t.successRate,
    'topup.confirmed.count': t.confirmed.count,
    'topup.confirmed.amount': sum(t.confirmed),
    'topup.cancelled.count': t.cancelled.count,
    'topup.cancelled.amount': sum(t.cancelled),
    'topup.reviewsOpened': t.reviewsOpened,
  });
  for (const [kind, row] of Object.entries(s.ledger)) {
    report(ctx, { [`ledger.${kind}.count`]: row.count, [`ledger.${kind}.sum`]: sum(row) });
  }
  report(ctx, {
    'ledger.net': money(s.ledgerNetTiyin),
    'gate.minOrders': s.gates.minOrders,
    'gate.delivery': s.gates.delivery,
    'gate.review': s.gates.review,
    'gate.verdict': s.gates.verdict,
  });
}

/**
 * stats:beta (K10): one read-only snapshot of the period, printed as `key=value` lines. Orders are
 * counted by creation (D-73 (13): the denominator is every order that was PAID); top-ups, payments
 * and ledger rows by their own time in the period. Exit 0 whatever the verdict: it is a report.
 */
export const STATS_BETA_COMMAND: CliCommand = {
  name: 'stats:beta',
  summary: 'closed-beta numbers of a period: delivery, review, loss, top-ups, ledger (read-only)',
  usage: USAGE,
  async run(ctx, argv) {
    const p = parse(
      argv,
      { days: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } },
      0,
    );
    const now = ctx.app.get<Clock>(CLOCK).now();
    const period = statsPeriod(
      { days: text(p, 'days'), from: text(p, 'from'), to: text(p, 'to') },
      now,
    );
    const stats = await ctx.app.get(BetaStatsService).report(period, now);
    printOrders(ctx, stats);
    printMoney(ctx, stats);
  },
};

export const STATS_COMMANDS: readonly CliCommand[] = [STATS_BETA_COMMAND];
