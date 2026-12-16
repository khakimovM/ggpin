import { Logger } from '@nestjs/common';
import { BUYPIN_ADAPTER, type AdapterHealth, type RecipientCheckResult } from '@repo/shared';
import {
  AdapterTransientError,
  type AdapterBalance,
  type PrepareContext,
  type PreparedFulfillment,
  type PrepareResult,
  type ProductRef,
  type RecipientCheckMoment,
  type SendResult,
  type SkuRef,
} from '../fulfillment-adapter';
import type {
  SupplierCall,
  SupplierConfirmCall,
  SupplierConfirmResult,
  SupplierLookupQuery,
  SupplierLookupResult,
  SupplierOrderAdapter,
} from '../supplier-orders';
import type { BuypinClient } from './buypin-client';
import { buypinPlayersOf, type BuypinGame } from './buypin-games';
import type { BuypinHealth } from './buypin-health';
import { BuypinError } from './buypin-http';
import { knownOrders, notAsked, notSent, transient } from './buypin-adapter-rules';
import type { BuypinOrders } from './buypin-orders';
import { buypinPlayerOf, buypinPlayerRef, isAskable, recipientResult } from './buypin-player';
import { buypinCost, buypinPriceInBounds } from './buypin-price';
import { parseBuypinSku, type BuypinSku } from './buypin-sku';

// The BuyPin payout (D-108, docs/suppliers/buypin.md): a game order paid from our prepaid USD
// balance. Registered only with BUYPIN_MODE=live (adapter-registry.ts). BuyPin has no idempotency
// key and no field for our reference, so this is a `supplierOrders` adapter: the core calls `send`
// once in the life of an order and everything after it only reads.
//
// Every `detail` is one of our own fixed codes: never BuyPin's text, a player id, a zone or a name.

const PREPARE_TIMEOUT_MS = 15_000;
const SEND_TIMEOUT_MS = 15_000;
/** The request gives up a little before the core's signal, so the reason is a TIMEOUT, not an abort. */
const SEND_HTTP_TIMEOUT_MS = SEND_TIMEOUT_MS - 500;
/** A read may first wait for a token of the ORDER lane (buypin-rate-limit.ts). */
const READ_TIMEOUT_MS = 15_000;
const POLL_MS = 5_000;
/**
 * The longest one price list is asked about a player while the customer waits and another list is still
 * to be asked: the whole check has about 8.5 s (recipient-lookup), a request alone may take 8.
 */
export const BUYPIN_LIST_CHECK_MS = 3_500;

const UNAVAILABLE: RecipientCheckResult = Object.freeze({ status: 'UNAVAILABLE' });

/** Our own name of the payout; BuyPin never sees it. One per order for ever (rules/45 step 5). */
export function buypinExternalRef(orderId: string): string {
  return `buypin-${orderId}`;
}

export interface BuypinAdapterDeps {
  readonly client: Pick<BuypinClient, 'account' | 'prices' | 'validatePlayer'>;
  readonly orders: Pick<BuypinOrders, 'reserve' | 'place' | 'status' | 'candidates'>;
  readonly health: Pick<BuypinHealth, 'health' | 'covers' | 'affords' | 'buying'>;
  readonly surchargeBps: number;
}

export class BuypinAdapter implements SupplierOrderAdapter {
  readonly code = BUYPIN_ADAPTER;
  readonly costCurrency = 'USDT';
  readonly supplierOrders = {
    prepareTimeoutMs: PREPARE_TIMEOUT_MS,
    sendTimeoutMs: SEND_TIMEOUT_MS,
    readTimeoutMs: READ_TIMEOUT_MS,
    pollMs: POLL_MS,
  };
  private readonly logger = new Logger(BuypinAdapter.name);

  constructor(private readonly deps: BuypinAdapterDeps) {}

  /**
   * The player behind the id. The question needs a game, and a product is not one: its packs are. They
   * may come from several of BuyPin's lists as long as those share their players (the two of PUBG
   * Mobile); then each list is asked until one is certain. Packs of games with different players in
   * one product are a catalog mistake: nobody can say whose id it is, so nothing is sold.
   */
  async validateRecipient(
    product: ProductRef,
    input: Readonly<Record<string, string>>,
    signal: AbortSignal,
    moment: RecipientCheckMoment = 'AFTER_PAYMENT',
  ): Promise<RecipientCheckResult> {
    const games = gamesOf(product.supplierSkus ?? []);
    if (new Set(games.map(buypinPlayersOf)).size !== 1) {
      this.logger.warn(`${product.slug}: its packs do not name one game of BuyPin`);
      return UNAVAILABLE;
    }
    const player = buypinPlayerOf(input);
    if (player === null || !games.every((game) => isAskable(game, player))) return UNAVAILABLE;
    const before = moment === 'BEFORE_PAYMENT';
    const lane = before ? 'LOOKUP' : 'ORDER';
    for (const [i, game] of games.entries()) {
      // A customer waits for the whole answer: a list that hangs must leave time for the next one.
      const hurry = before && i < games.length - 1;
      const limit = hurry
        ? AbortSignal.any([signal, AbortSignal.timeout(BUYPIN_LIST_CHECK_MS)])
        : signal;
      const check = await this.deps.client.validatePlayer(game, player, limit, lane);
      if (check.status !== 'UNAVAILABLE') return recipientResult(check, moment);
    }
    return UNAVAILABLE;
  }

  async quote(
    _product: ProductRef,
    sku: SkuRef,
  ): Promise<{ readonly currency: 'USDT'; readonly costMinor: bigint }> {
    const code = parseBuypinSku(sku.supplierSku);
    const price = code === null ? null : await this.priceOf(code);
    if (price === null) throw new Error('BuyPin does not sell this pack now');
    return { currency: 'USDT', costMinor: buypinCost(price, this.deps.surchargeBps) };
  }

  /**
   * Reads only. The pack is the code the customer's price was made from (D-108 (1)); the player is the
   * one the customer confirmed: an id in a game never moves to another person, so the handle is
   * compared and the name is not asked again. The price is read now, because BuyPin takes its own at
   * the purchase and no expected price can be sent along, and our balance must cover it. Last, the
   * purchase's request token is taken.
   */
  async prepare(context: PrepareContext, call?: SupplierCall): Promise<PrepareResult> {
    const code = parseBuypinSku(context.sku.supplierSku);
    if (code === null) return refused('no BuyPin code');
    const player = buypinPlayerOf(context.recipient.fields);
    if (player === null || !isAskable(code.game, player)) return refused('no such player form');
    const { providerRef } = context.recipient;
    if (providerRef === null) return { status: 'RECIPIENT_GONE' };
    if (providerRef !== buypinPlayerRef(code.game, player)) return { status: 'RECIPIENT_CHANGED' };
    const price = await this.priceOf(code, call?.signal).catch(transient);
    if (price === null) return refused('not for sale now');
    const costMinor = buypinCost(price, this.deps.surchargeBps);
    // Before the token and before anything is committed: a purchase the balance does not cover would
    // be refused, and the order has no second one. It waits for the top-up instead (HELD, released).
    if (!(await this.deps.health.covers(costMinor))) {
      throw new AdapterTransientError('buypin: the balance does not cover the purchase');
    }
    if (!(await this.deps.orders.reserve(call?.signal))) {
      throw new AdapterTransientError('buypin: no request token for the purchase');
    }
    return {
      status: 'READY',
      prepared: {
        adapter: this.code,
        costCurrency: 'USDT',
        costMinor,
        request: {
          game: code.game,
          productId: code.productId,
          priceMicroUsdt: price.toString(),
          costMicroUsdt: costMinor.toString(),
        },
        externalRef: buypinExternalRef(context.orderId),
      },
    };
  }

  /** THE purchase. The core calls it once in the life of an order. */
  async send(
    context: PrepareContext,
    prepared: PreparedFulfillment,
    call?: SupplierCall,
  ): Promise<SendResult> {
    const code = parseBuypinSku(context.sku.supplierSku);
    const player = buypinPlayerOf(context.recipient.fields);
    const externalRef = buypinExternalRef(context.orderId);
    // Nothing has left this process on this branch.
    if (code === null || player === null || prepared.externalRef !== externalRef) {
      return notSent('BAD_CALL');
    }
    const ended = this.deps.health.buying(prepared.costMinor, context.userId);
    const placed = await this.deps.orders
      .place(code, player, SEND_HTTP_TIMEOUT_MS, call?.signal)
      .catch((error: unknown) => {
        ended({ kind: 'UNKNOWN', code: 'NETWORK' });
        throw error;
      });
    ended(placed);
    if (placed.kind === 'CREATED') {
      return { status: 'SENT', externalRef, supplierOrderId: placed.orderId };
    }
    return placed.kind === 'REFUSED'
      ? notSent(placed.code)
      : { status: 'UNKNOWN', detail: placed.code };
  }

  async confirm(
    context: PrepareContext,
    _externalRef: string,
    call: SupplierConfirmCall,
  ): Promise<SupplierConfirmResult> {
    const code = parseBuypinSku(context.sku.supplierSku);
    if (code === null) return { status: 'UNKNOWN', detail: 'NO_CODE' };
    // A failed read is a throw: the core asks again later. A 200 of a shape we do not know is not
    // asked again: it would be the same a minute later, so a person looks at the order.
    const order = await this.deps.orders
      .status(code.game, call.supplierOrderId, call.signal)
      .catch((error: unknown) => {
        if (error instanceof BuypinError && error.code === 'SHAPE') return null;
        throw notAsked(error);
      });
    if (order === null) return { status: 'UNKNOWN', detail: 'SHAPE' };
    const about = { supplierOrderId: order.orderId };
    if (order.state === 'PENDING') return { status: 'PENDING', ...about };
    const response = { state: order.state };
    return order.state === 'COMPLETED'
      ? { status: 'DELIVERED', ...about, response }
      : { status: 'NOT_DELIVERED', ...about, supplierStatus: order.state, response };
  }

  async lookup(query: SupplierLookupQuery): Promise<SupplierLookupResult> {
    const { context, sentAfter, sentBefore, known, signal } = query;
    const code = parseBuypinSku(context.sku.supplierSku);
    const player = buypinPlayerOf(context.recipient.fields);
    if (code === null || player === null) return { status: 'UNAVAILABLE' };
    try {
      const { orders } = this.deps;
      const wanted = { sku: code, player, sentAfter, sentBefore, known: knownOrders(known) };
      const ids = await orders.candidates(wanted, signal);
      return { status: 'FOUND', supplierOrderIds: ids };
    } catch (error) {
      if (!(error instanceof BuypinError) || error.code === 'BUDGET') throw notAsked(error);
      this.logger.warn(`the BuyPin order list was not read (${error.code})`);
      return { status: 'UNAVAILABLE' };
    }
  }

  async getBalance(): Promise<AdapterBalance> {
    const { balanceMicroUsdt } = await this.deps.client.account();
    return { currency: 'USDT', amountMinor: balanceMicroUsdt };
  }

  affords(costMinor: bigint): boolean {
    return this.deps.health.affords(costMinor);
  }

  health(): Promise<AdapterHealth> {
    return Promise.resolve(this.deps.health.health());
  }

  /** Null: not in the list as buyable and automatic, or a price no pack can have. */
  private async priceOf(code: BuypinSku, signal?: AbortSignal): Promise<bigint | null> {
    const price = (await this.deps.client.prices(code.game, signal, 'ORDER')).get(code.productId);
    return price !== undefined && buypinPriceInBounds(price) ? price : null;
  }
}

function gamesOf(codes: readonly string[]): readonly BuypinGame[] {
  const parsed = codes.map(parseBuypinSku).filter((code): code is BuypinSku => code !== null);
  return [...new Set(parsed.map((code) => code.game))];
}

function refused(reason: string): PrepareResult {
  return { status: 'REFUSED', reason: `buypin: ${reason}`, code: 'PRODUCT' };
}
