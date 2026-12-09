// The closed-beta exit criteria (docs/11 phase 11, D-73 (13)), as pure integer arithmetic:
// - denominator: every order that was PAID in the period (an order is born PAID, so: created);
// - delivery: DELIVERED within 24 h of creation, at least 99 %;
// - NEEDS_REVIEW: an order that entered it at least once, under 0.5 %;
// - at least 200 orders, otherwise the beta is extended (up to two weeks).
// No floats: every threshold is compared by cross-multiplication, rates are printed from basis
// points rounded down.

export const BETA_DELIVERY_SLA_MS = 24 * 60 * 60 * 1000;
export const BETA_MIN_ORDERS = 200;
/** Delivered within the SLA: at least 99 % (9 900 of 10 000). */
export const BETA_DELIVERY_MIN_BPS = 9_900;
/** Entered NEEDS_REVIEW at least once: strictly under 0.5 % (50 of 10 000). */
export const BETA_REVIEW_MAX_BPS = 50;
const BPS = 10_000;

export type GateResult = 'PASS' | 'FAIL' | 'PENDING' | 'NO_DATA';
export type BetaVerdict = 'PASS' | 'FAIL' | 'PENDING' | 'NOT_ENOUGH_ORDERS';

export interface GateInput {
  /** Orders created in the period (all born PAID). */
  readonly total: number;
  readonly deliveredInSla: number;
  /** Not delivered yet, still able to deliver, and younger than the SLA: may still count. */
  readonly pendingSla: number;
  readonly reviewEver: number;
  /** Not delivered, not final and not yet in review: may still enter NEEDS_REVIEW. */
  readonly mayEnterReview: number;
}

export interface BetaGates {
  readonly minOrders: 'PASS' | 'SHORT';
  readonly delivery: GateResult;
  readonly review: GateResult;
  readonly verdict: BetaVerdict;
}

/** `part / whole` as a percent with two decimals, rounded down ("99.50%"); "-" for 0 / 0. */
export function percent(part: number, whole: number): string {
  if (whole <= 0) return '-';
  const bps = Math.floor((part * BPS) / whole);
  const whole100 = Math.floor(bps / 100);
  return `${String(whole100)}.${String(bps % 100).padStart(2, '0')}%`;
}

/** part / whole >= bps / 10 000, exactly. */
const atLeast = (part: number, whole: number, bps: number): boolean => part * BPS >= bps * whole;
/** part / whole < bps / 10 000, exactly. */
const under = (part: number, whole: number, bps: number): boolean => part * BPS < bps * whole;

/**
 * Delivery: already enough delivered → PASS (more deliveries only raise it); not enough even if
 * every pending order delivers in time → FAIL; otherwise PENDING.
 */
function deliveryGate(input: GateInput): GateResult {
  if (input.total === 0) return 'NO_DATA';
  if (atLeast(input.deliveredInSla, input.total, BETA_DELIVERY_MIN_BPS)) return 'PASS';
  const best = input.deliveredInSla + input.pendingSla;
  return atLeast(best, input.total, BETA_DELIVERY_MIN_BPS) ? 'PENDING' : 'FAIL';
}

/** Review: already at the limit → FAIL; under it even if every open order enters review → PASS. */
function reviewGate(input: GateInput): GateResult {
  if (input.total === 0) return 'NO_DATA';
  if (!under(input.reviewEver, input.total, BETA_REVIEW_MAX_BPS)) return 'FAIL';
  const worst = input.reviewEver + input.mayEnterReview;
  return under(worst, input.total, BETA_REVIEW_MAX_BPS) ? 'PASS' : 'PENDING';
}

export function betaGates(input: GateInput): BetaGates {
  const minOrders = input.total >= BETA_MIN_ORDERS ? 'PASS' : 'SHORT';
  const delivery = deliveryGate(input);
  const review = reviewGate(input);
  const gates = [delivery, review];
  const verdict: BetaVerdict = gates.includes('FAIL')
    ? 'FAIL'
    : minOrders === 'SHORT'
      ? 'NOT_ENOUGH_ORDERS'
      : gates.every((gate) => gate === 'PASS')
        ? 'PASS'
        : 'PENDING';
  return { minOrders, delivery, review, verdict };
}
