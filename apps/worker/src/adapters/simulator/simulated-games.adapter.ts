import type { CostCurrency, NeedsReviewProof, RecipientCheckResult } from '@repo/shared';
import {
  AdapterTransientError,
  type AdapterBalance,
  type ConfirmResult,
  type FulfillmentAdapter,
  type PrepareContext,
  type PrepareResult,
  type PreparedFulfillment,
  type ProductRef,
  type SendResult,
  type SkuRef,
} from '../fulfillment-adapter';
import { SIM_GAMES_ADAPTER, simulatedGameCost } from './simulated-games-prices';
import { assertSimulatorAllowed, type SimulatorEnv } from './simulator-guard';
import {
  SIM_PLAYER_LOST_ANSWER_PREFIX,
  SIM_PLAYER_UNAVAILABLE_PREFIX,
  simulatedPlayerOf,
  simulatedPlayerProblem,
  simulatedPlayerValidation,
  type SimScenario,
  type SimulatorScript,
} from './simulator-script';

// The game supplier of a dry run (D-107): a GAME_ID order (`playerId`, or `playerId` + `zone`) paid
// in USDT from a supplier balance, through send -> confirm. Fake prices, no network, memory only.
// What it does per order or per player id: the table in simulator-script.ts.

/**
 * Our reference at the supplier, known before sending (rules/45 step 5): the order id is the
 * idempotency key (CLAUDE.md §5.4), never the attempt number.
 */
export function simulatedGamesRef(orderId: string): string {
  return `sim-games-${orderId}`;
}

// What an adapter could claim when the supplier refuses before taking the order. The core never
// acts on a MANUAL proof by itself (CR M2), so the order goes to NEEDS_REVIEW.
const REFUSAL_PROOF: NeedsReviewProof = {
  kind: 'MANUAL',
  evidence: 'simulated game supplier refused the order before accepting it',
  reason: 'simulated refusal',
};

export class SimulatedGamesAdapter implements FulfillmentAdapter {
  readonly code = SIM_GAMES_ADAPTER;
  readonly costCurrency = 'USDT';
  /** Every top-up the simulated supplier carried out, by our reference, in order. */
  private readonly topups: string[] = [];

  constructor(
    env: SimulatorEnv,
    private readonly script: SimulatorScript,
  ) {
    assertSimulatorAllowed(env);
  }

  validateRecipient(
    _product: ProductRef,
    input: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ): Promise<RecipientCheckResult> {
    if (signal?.aborted === true) return Promise.resolve({ status: 'UNAVAILABLE' });
    return Promise.resolve(simulatedPlayerValidation(this.script.scenarioFor(null), input));
  }

  quote(
    product: ProductRef,
    sku: SkuRef,
  ): Promise<{ readonly currency: CostCurrency; readonly costMinor: bigint }> {
    const costMinor = simulatedGameCost(product.slug, sku);
    if (costMinor === null) return Promise.reject(new Error('no simulated price for this line'));
    return Promise.resolve({ currency: 'USDT', costMinor });
  }

  prepare(context: PrepareContext): Promise<PrepareResult> {
    const scenario = this.script.scenarioFor(context.orderId);
    if (this.playerStartsWith(context, SIM_PLAYER_UNAVAILABLE_PREFIX)) {
      return Promise.reject(new AdapterTransientError('simulated game supplier outage'));
    }
    const problem = simulatedPlayerProblem(scenario, context.recipient);
    if (problem !== null) return Promise.resolve({ status: problem });
    const base = simulatedGameCost(context.product.slug, context.sku);
    if (base === null) {
      return Promise.resolve({ status: 'REFUSED', reason: 'simulated: not sold', code: 'PRODUCT' });
    }
    const costMinor = scenario === 'PRICE_UP' ? base * 2n : base;
    const externalRef = simulatedGamesRef(context.orderId);
    return Promise.resolve({
      status: 'READY',
      prepared: {
        adapter: this.code,
        costCurrency: 'USDT',
        costMinor,
        request: {
          simulated: true,
          supplierRef: externalRef,
          supplierSku: context.sku.supplierSku ?? null,
          amountMicroUsdt: costMinor.toString(),
        },
        externalRef,
      },
    });
  }

  send(context: PrepareContext, prepared: PreparedFulfillment): Promise<SendResult> {
    const scenario = this.script.scenarioFor(context.orderId);
    const ref = simulatedGamesRef(context.orderId);
    if (prepared.externalRef !== ref) {
      return Promise.resolve({ status: 'UNKNOWN', detail: 'not the reference of this order' });
    }
    const taken = this.topups.includes(ref);
    if (!taken) {
      if (scenario === 'NOT_SENT') {
        return Promise.resolve({ status: 'NOT_SENT', proof: REFUSAL_PROOF });
      }
      // A repeat of a reference is answered like the first time, never carried out twice.
      this.topups.push(ref);
    }
    if (this.answerLost(context, scenario)) {
      return Promise.resolve({ status: 'UNKNOWN', detail: 'simulated: sent, no answer' });
    }
    return Promise.resolve({ status: 'SENT', externalRef: ref, response: { simulated: true } });
  }

  confirm(context: PrepareContext, externalRef: string): Promise<ConfirmResult> {
    const scenario = this.script.scenarioFor(context.orderId);
    if (scenario === 'TIMEOUT') return Promise.resolve({ status: 'PENDING' });
    // A reference it does not know (a restarted worker lost this memory) proves nothing.
    if (!this.topups.includes(externalRef) || this.answerLost(context, scenario)) {
      return Promise.resolve({ status: 'UNKNOWN', detail: 'simulated' });
    }
    return Promise.resolve({ status: 'DELIVERED', response: { simulated: true } });
  }

  getBalance(): Promise<AdapterBalance> {
    return Promise.resolve({ currency: 'USDT', amountMinor: 1_000_000_000n });
  }

  health(): Promise<'OK'> {
    return Promise.resolve('OK');
  }

  /** The references of the top-ups carried out so far (tests: one per order, whatever is repeated). */
  carriedOut(): readonly string[] {
    return [...this.topups];
  }

  private answerLost(context: PrepareContext, scenario: SimScenario): boolean {
    return scenario === 'UNKNOWN' || this.playerStartsWith(context, SIM_PLAYER_LOST_ANSWER_PREFIX);
  }

  private playerStartsWith(context: PrepareContext, prefix: string): boolean {
    return simulatedPlayerOf(context.recipient.fields)?.playerId.startsWith(prefix) === true;
  }
}
