import { Injectable } from '@nestjs/common';
import {
  INTENT_STATUSES,
  LEDGER_KINDS,
  MoneyError,
  ORDER_STATUSES,
  orderGrossProfitTiyin,
} from '@repo/shared';
import { BETA_DELIVERY_SLA_MS, betaGates, percent, type BetaGates } from './beta-gates';
import {
  BetaStatsRepository,
  type CohortRow,
  type Counted,
  type DeliveredMoneyRow,
  type StatsPeriod,
} from './beta-stats.repository';

/** Gross profit of the period's DELIVERED orders (docs/03 formula, money-pricing.ts). */
export interface LossTally {
  orders: number;
  lossOrders: number;
  lossTiyin: bigint;
  profitTiyin: bigint;
  /** Rows the profit formula refuses (unknown cost currency or FX pair): counted, never hidden. */
  unpriced: number;
}

export interface CountSum {
  readonly count: number;
  readonly sumTiyin: bigint;
}

/** Aggregates only: no id, user, recipient, card or hash ever reaches this shape. */
export interface BetaStats {
  readonly period: StatsPeriod;
  readonly cohort: CohortRow;
  readonly byStatus: Readonly<Record<string, number>>;
  readonly everEntered: Readonly<Record<string, number>>;
  readonly rates: Readonly<Record<'delivery' | 'review' | 'failed' | 'refunded' | 'held', string>>;
  readonly gates: BetaGates;
  readonly loss: Readonly<LossTally> & { readonly rate: string };
  readonly topups: {
    readonly intents: Readonly<Record<string, CountSum>>;
    /** PAID among the intents that reached an outcome (PENDING ones are left out). */
    readonly successRate: string;
    readonly confirmed: CountSum;
    readonly cancelled: CountSum;
    readonly reviewsOpened: number;
  };
  readonly ledger: Readonly<Record<string, CountSum>>;
  readonly ledgerNetTiyin: bigint;
}

function countsOf(rows: readonly Counted[], keys: readonly string[]): Record<string, number> {
  const all: Record<string, number> = {};
  for (const key of keys) all[key] = rows.find((r) => r.key === key)?.count ?? 0;
  return all;
}

function sumsOf(rows: readonly Counted[], keys: readonly string[]): Record<string, CountSum> {
  const all: Record<string, CountSum> = {};
  for (const key of keys) {
    const row = rows.find((r) => r.key === key);
    all[key] = { count: row?.count ?? 0, sumTiyin: row?.sumTiyin ?? 0n };
  }
  return all;
}

/** Folds one batch of delivered orders into the tally (exported for the unit test). */
export function foldDelivered(tally: LossTally, rows: readonly DeliveredMoneyRow[]): void {
  for (const row of rows) {
    tally.orders += 1;
    let profit: bigint;
    try {
      profit = orderGrossProfitTiyin({
        priceTiyin: row.priceTiyin,
        discountTiyin: row.discountTiyin,
        costCurrency: row.costCurrency,
        costMinor: row.costMinor,
        fxPair: row.fxRate.pair,
        rate: row.fxRate.rate,
      });
    } catch (error) {
      // Only the formula's own refusal (unknown currency or pair, bad rate) is an unpriced row;
      // anything else is a bug and must stop the report rather than hide in a counter.
      if (!(error instanceof MoneyError)) throw error;
      tally.unpriced += 1;
      continue;
    }
    tally.profitTiyin += profit;
    if (profit < 0n) {
      tally.lossOrders += 1;
      tally.lossTiyin -= profit;
    }
  }
}

/**
 * `stats:beta` (D-73 (13), docs/11 phase 11): the closed-beta numbers of a period, read-only.
 * The whole shop, not one user: this is the owner's view (like the admin dashboard), and it
 * prints only counts, rates and sums.
 */
@Injectable()
export class BetaStatsService {
  constructor(private readonly repo: BetaStatsRepository) {}

  async report(period: StatsPeriod, now: Date): Promise<BetaStats> {
    const tally: LossTally = {
      orders: 0,
      lossOrders: 0,
      lossTiyin: 0n,
      profitTiyin: 0n,
      unpriced: 0,
    };
    const snap = await this.repo.snapshot({
      period,
      now,
      slaMs: BETA_DELIVERY_SLA_MS,
      onDelivered: (rows) => foldDelivered(tally, rows),
    });
    const { cohort } = snap;
    const ever = countsOf(snap.everEntered, ORDER_STATUSES);
    const intents = sumsOf(snap.intents, INTENT_STATUSES);
    const decided =
      (intents.PAID?.count ?? 0) + (intents.CANCELLED?.count ?? 0) + (intents.EXPIRED?.count ?? 0);
    const ledger = sumsOf(snap.ledger, LEDGER_KINDS);
    return {
      period,
      cohort,
      byStatus: countsOf(snap.byStatus, ORDER_STATUSES),
      everEntered: ever,
      rates: {
        delivery: percent(cohort.deliveredInSla, cohort.total),
        review: percent(ever.NEEDS_REVIEW ?? 0, cohort.total),
        failed: percent(ever.FAILED ?? 0, cohort.total),
        refunded: percent(ever.REFUNDED ?? 0, cohort.total),
        held: percent(ever.HELD ?? 0, cohort.total),
      },
      gates: betaGates({
        total: cohort.total,
        deliveredInSla: cohort.deliveredInSla,
        pendingSla: cohort.pendingSla,
        reviewEver: ever.NEEDS_REVIEW ?? 0,
        mayEnterReview: cohort.mayEnterReview,
      }),
      loss: { ...tally, rate: percent(tally.lossOrders, tally.orders) },
      topups: {
        intents,
        successRate: percent(intents.PAID?.count ?? 0, decided),
        confirmed: {
          count: snap.paymentsConfirmed.count,
          sumTiyin: snap.paymentsConfirmed.sumTiyin,
        },
        cancelled: {
          count: snap.paymentsCancelled.count,
          sumTiyin: snap.paymentsCancelled.sumTiyin,
        },
        reviewsOpened: snap.reviewsOpened,
      },
      ledger,
      ledgerNetTiyin: Object.values(ledger).reduce((sum, row) => sum + row.sumTiyin, 0n),
    };
  }
}
