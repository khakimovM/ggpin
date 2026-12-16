import type { CostCurrency, NeedsReviewProof, RecipientCheckResult } from '@repo/shared';
import {
  AdapterTransientError,
  type AdapterBalance,
  type PrepareContext,
  type PrepareResult,
  type PreparedFulfillment,
  type ProductRef,
  type SendResult,
  type SkuRef,
} from '../fulfillment-adapter';
import {
  SUPPLIER_LOOKUP_MAX_SKEW_MS,
  type SupplierCall,
  type SupplierConfirmCall,
  type SupplierConfirmResult,
  type SupplierLookupQuery,
  type SupplierLookupResult,
  type SupplierOrderAdapter,
} from '../supplier-orders';
import { SIM_GAMES_ADAPTER, simulatedGameCost } from './simulated-games-prices';
import { assertSimulatorAllowed, type SimulatorEnv } from './simulator-guard';
import {
  SIM_PLAYER_UNAVAILABLE_PREFIX,
  simulatedGameScenario,
  simulatedPlayerOf,
  simulatedPlayerProblem,
  simulatedPlayerValidation,
} from './simulated-players';
import type { SimScenario, SimulatorScript } from './simulator-script';

// The game supplier of a dry run (D-107): a GAME_ID order (`playerId`, or `playerId` + `zone`) paid
// in USDT from a supplier balance. It behaves like the suppliers without an idempotency key (D-108):
// every `send` is a new order with its own id, `confirm` asks by that id, `lookup` lists the
// orders that could be ours. Fake prices, no network, memory only. What it does per order or per
// player id: the table in simulator-script.ts.

/**
 * Our own name of the payout, known before sending (rules/45 step 5). The supplier never sees it; on
 * the attempt it keeps UNIQUE (adapter, externalRef) at one payout per order (CLAUDE.md §5.4).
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

export class SimulatedGamesAdapter implements SupplierOrderAdapter {
  readonly code = SIM_GAMES_ADAPTER;
  readonly costCurrency = 'USDT';
  readonly supplierOrders = {
    prepareTimeoutMs: 5_000,
    sendTimeoutMs: 5_000,
    readTimeoutMs: 2_000,
  };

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

  send(
    context: PrepareContext,
    prepared: PreparedFulfillment,
    _call?: SupplierCall,
  ): Promise<SendResult> {
    const scenario = this.scenarioOf(context);
    const ref = simulatedGamesRef(context.orderId);
    const player = simulatedPlayerOf(context.recipient.fields);
    if (prepared.externalRef !== ref || player === null) {
      return Promise.resolve({ status: 'UNKNOWN', detail: 'not the reference of this order' });
    }
    if (scenario === 'NOT_SENT') {
      return Promise.resolve({ status: 'NOT_SENT', proof: REFUSAL_PROOF });
    }
    const book = this.script.gameOrders;
    const now = Date.now();
    const order = book.add({
      ourRef: ref,
      supplierSku: context.sku.supplierSku ?? '',
      ...player,
      createdAtMs: now,
      listedAtMs:
        scenario === 'UNKNOWN' ? Infinity : scenario === 'LATE_ID' ? now + book.lateIdMs : now,
      doneAtMs:
        scenario === 'TIMEOUT' ? Infinity : scenario === 'SLOW' ? now + book.slowTopupMs : now,
      outcome: scenario === 'SUPPLIER_FAILED' ? 'FAILED' : 'COMPLETED',
    });
    if (scenario === 'UNKNOWN' || scenario === 'LOST_ANSWER') {
      return Promise.resolve({ status: 'UNKNOWN', detail: 'simulated: sent, no answer' });
    }
    return Promise.resolve({
      status: 'SENT',
      externalRef: ref,
      response: { simulated: true },
      ...(scenario === 'LATE_ID' ? {} : { supplierOrderId: order.id }),
    });
  }

  confirm(
    _context: PrepareContext,
    _externalRef: string,
    call: SupplierConfirmCall,
  ): Promise<SupplierConfirmResult> {
    const order = this.script.gameOrders.byId(call.supplierOrderId);
    // An order it does not know (a restarted worker lost this memory) proves nothing.
    if (order === null) return Promise.resolve({ status: 'UNKNOWN', detail: 'simulated' });
    // The id of the order it found: a real answer carries its own, and the core compares it.
    const about = { supplierOrderId: order.id };
    if (Date.now() < order.doneAtMs) return Promise.resolve({ status: 'PENDING', ...about });
    const response = { simulated: true };
    return Promise.resolve(
      order.outcome === 'COMPLETED'
        ? { status: 'DELIVERED', ...about, response }
        : { status: 'NOT_DELIVERED', ...about, supplierStatus: order.outcome, response },
    );
  }

  lookup(query: SupplierLookupQuery): Promise<SupplierLookupResult> {
    const player = simulatedPlayerOf(query.context.recipient.fields);
    if (player === null) return Promise.resolve({ status: 'UNAVAILABLE' });
    const from = query.sentAfter.getTime() - SUPPLIER_LOOKUP_MAX_SKEW_MS;
    const to = query.sentBefore.getTime() + SUPPLIER_LOOKUP_MAX_SKEW_MS;
    const ours = this.script.gameOrders
      .listed(Date.now())
      .filter(
        (order) =>
          order.supplierSku === query.context.sku.supplierSku &&
          order.playerId === player.playerId &&
          order.zone === player.zone &&
          order.createdAtMs >= from &&
          order.createdAtMs <= to,
      );
    return Promise.resolve({ status: 'FOUND', supplierOrderIds: ours.map((order) => order.id) });
  }

  getBalance(): Promise<AdapterBalance> {
    return Promise.resolve({ currency: 'USDT', amountMinor: 1_000_000_000n });
  }

  health(): Promise<'OK'> {
    return Promise.resolve('OK');
  }

  /** Our references of the orders the supplier took, one per `send` (tests: never two the same). */
  carriedOut(): readonly string[] {
    return this.script.gameOrders.all().map((order) => order.ourRef);
  }

  private scenarioOf(context: PrepareContext): SimScenario {
    return simulatedGameScenario(
      this.script.scenarioFor(context.orderId),
      context.recipient.fields,
    );
  }

  private playerStartsWith(context: PrepareContext, prefix: string): boolean {
    return simulatedPlayerOf(context.recipient.fields)?.playerId.startsWith(prefix) === true;
  }
}
