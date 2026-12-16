import { SUPPLIER_LOOKUP_MAX_SKEW_MS } from '../supplier-orders';
import { BUYPIN_ORDER_TOKEN_WAIT_MS, type BuypinClient } from './buypin-client';
import { BuypinError, type BuypinErrorCode, type BuypinHttp } from './buypin-http';
import {
  parseCreatedOrder,
  parseOrderPage,
  parseOrderStatus,
  type BuypinKnownOrder,
  type BuypinOrderState,
} from './buypin-order-parsers';
import { isRefusalBody } from './buypin-parsers';
import type { BuypinPlayer } from './buypin-player';
import type { BuypinRateLimiter } from './buypin-rate-limit';
import type { BuypinSku } from './buypin-sku';

// The orders of BuyPin (D-108): the one purchase call and the two reads that follow it. Built only
// for BUYPIN_MODE=live (buypin.module.ts). Their API has no idempotency key and no place for our own
// reference, so `place` is for ONE call in the life of an order; the core sees to that.

/** Pages of the list one lookup reads at most: 500 orders since the day before. */
export const BUYPIN_MAX_ORDER_PAGES = 5;
/** An order younger than this may not be in their list yet (its POST and the list's own delay). */
export const BUYPIN_LIST_SETTLE_MS = 5 * 60_000;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** The order that is looked for, and our other orders the list can be checked against. */
export interface BuypinLookup {
  readonly sku: BuypinSku;
  readonly player: BuypinPlayer;
  readonly sentAfter: Date;
  readonly sentBefore: Date;
  readonly known: readonly BuypinKnownOrder[];
}

export type BuypinPlaced =
  | { readonly kind: 'CREATED'; readonly orderId: string }
  /** BuyPin's own documented refusal: no order is being delivered. */
  | { readonly kind: 'REFUSED'; readonly code: BuypinErrorCode }
  /** Anything else: the order may exist. */
  | { readonly kind: 'UNKNOWN'; readonly code: BuypinErrorCode };

/** The statuses their docs list as "refused, nothing is charged (or it was given back)". */
const REFUSALS: ReadonlyMap<number, BuypinErrorCode> = new Map([
  [401, 'AUTH'],
  [403, 'AUTH'],
  [404, 'NOT_FOUND'],
  [422, 'REFUSED'],
]);

export class BuypinOrders {
  constructor(
    private readonly http: Pick<BuypinHttp, 'placeOrder'>,
    private readonly client: Pick<BuypinClient, 'read'>,
    private readonly limiter: BuypinRateLimiter,
  ) {}

  /**
   * Takes the purchase's token before anything is committed; false: not now, try again later. Their
   * limit is one per key, so a 429 on a customer's player check stops the purchase too.
   */
  async reserve(signal?: AbortSignal): Promise<boolean> {
    if (this.limiter.paused('LOOKUP')) return false;
    const taken = await this.limiter.waitFor('ORDER', BUYPIN_ORDER_TOKEN_WAIT_MS, signal);
    return taken && !this.limiter.paused('LOOKUP');
  }

  /**
   * THE purchase: one POST, never repeated here. Its token was taken by `reserve`. Never throws for
   * an answer or for the lack of one. A refusal is believed only with BuyPin's own error body: the
   * same status from something in front of it says nothing about the order.
   */
  async place(
    sku: BuypinSku,
    player: BuypinPlayer,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<BuypinPlaced> {
    const call = { op: 'CREATE_ORDER', ...sku, ...player } as const;
    let answer: Awaited<ReturnType<BuypinHttp['placeOrder']>>;
    try {
      answer = await this.http.placeOrder(call, timeoutMs, signal);
    } catch (error) {
      if (!(error instanceof BuypinError)) throw error;
      // BAD_CALL is thrown while the request is being built: nothing left this process.
      const kind = error.code === 'BAD_CALL' ? 'REFUSED' : 'UNKNOWN';
      return { kind, code: error.code };
    }
    const { status, json, retryAfterSec } = answer;
    if (status === 201 || status === 200) {
      const orderId = parseCreatedOrder(json, sku.productId);
      return orderId === null ? { kind: 'UNKNOWN', code: 'SHAPE' } : { kind: 'CREATED', orderId };
    }
    if (status === 429) {
      this.limiter.pause('ORDER', retryAfterSec);
      return { kind: 'REFUSED', code: 'RATE_LIMITED' };
    }
    const refusal = REFUSALS.get(status);
    if (refusal !== undefined && isRefusalBody(json)) return { kind: 'REFUSED', code: refusal };
    return { kind: 'UNKNOWN', code: status >= 500 ? 'SERVER' : 'SHAPE' };
  }

  /** What BuyPin says about one order, with the id ITS answer carries. Null: an unknown shape. */
  async status(
    game: BuypinSku['game'],
    orderId: string,
    signal?: AbortSignal,
  ): Promise<{ readonly orderId: string; readonly state: BuypinOrderState } | null> {
    return parseOrderStatus(
      await this.client.read({ op: 'ORDER_STATUS', game, orderId }, signal, 'ORDER'),
    );
  }

  /**
   * Every order of the list that could be this one. Throws a BuypinError when the list was not read
   * to its end: "not read" must never look like "not there". A list that shows none of our orders
   * which must be in it (another shop's, a filter that means something else) was not read either.
   */
  async candidates(
    { sku, player, sentAfter, sentBefore, known }: BuypinLookup,
    signal?: AbortSignal,
  ): Promise<readonly string[]> {
    const from = new Date(sentAfter.getTime() - SUPPLIER_LOOKUP_MAX_SKEW_MS);
    const to = new Date(sentBefore.getTime() + SUPPLIER_LOOKUP_MAX_SKEW_MS);
    // The filter takes a day of a time zone their docs do not name: one day more covers every zone.
    const dateFrom = new Date(from.getTime() - DAY_MS).toISOString().slice(0, 10);
    const found = new Set<string>();
    let showsKnown = !known.some((order) => mustBeListed(order, dateFrom, sentBefore));
    for (let page = 1; page <= BUYPIN_MAX_ORDER_PAGES; page += 1) {
      const json = await this.client.read({ op: 'ORDER_LIST', page, dateFrom }, signal, 'ORDER');
      const read = parseOrderPage(json, { sku, player, from, to, known });
      if (read === null || read.page !== page) throw new BuypinError('SHAPE');
      for (const id of read.orderIds) found.add(id);
      showsKnown ||= read.showsKnown;
      if (page < read.lastPage) continue;
      if (!showsKnown) throw new BuypinError('LIST_NOT_OURS');
      return [...found];
    }
    throw new BuypinError('TOO_LARGE');
  }
}

/** Surely inside the asked days, in any time zone, and old enough to be shown. */
function mustBeListed({ sentAt }: BuypinKnownOrder, dateFrom: string, now: Date): boolean {
  // That day begins last in the zone UTC-12.
  const coveredFromMs = Date.parse(dateFrom) + 12 * HOUR_MS + SUPPLIER_LOOKUP_MAX_SKEW_MS;
  const sentMs = sentAt.getTime();
  return sentMs >= coveredFromMs && sentMs <= now.getTime() - BUYPIN_LIST_SETTLE_MS;
}
