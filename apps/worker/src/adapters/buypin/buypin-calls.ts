import { isBuypinGame, type BuypinGame } from './buypin-games';
import { BuypinError } from './buypin-error';
import { isBuypinProductId } from './buypin-sku';

// Everything that can be asked of buypin.net (D-108), as two closed lists: `BuypinCall` moves no
// money, `BuypinOrderCall` is THE purchase. They are two types on purpose: BuypinHttp.send takes the
// first one only, so a reader (the prices, the health look, the recorder CLI) cannot buy anything.
// The only place a path or a method comes from.

export type BuypinCall =
  | { readonly op: 'ME' }
  | { readonly op: 'PRODUCTS'; readonly game: BuypinGame }
  /** A POST by BuyPin's design, but free: it returns the player's name (the Validation plan). */
  | {
      readonly op: 'VALIDATE_PLAYER';
      readonly game: BuypinGame;
      readonly playerId: string;
      readonly zone: string | null;
    }
  /** The recorder CLI only: the newest few orders, to learn the shape of an order row. */
  | { readonly op: 'ORDERS' }
  /** One page of our orders since a day (`Y-m-d`), to find the one whose answer was lost. */
  | { readonly op: 'ORDER_LIST'; readonly page: number; readonly dateFrom: string }
  /** A POST by BuyPin's design, but it only reads the status of one order. */
  | { readonly op: 'ORDER_STATUS'; readonly game: BuypinGame; readonly orderId: string };

/** POST /games/{game}/order: takes the price from our balance at once. */
export interface BuypinOrderCall {
  readonly op: 'CREATE_ORDER';
  readonly game: BuypinGame;
  readonly productId: string;
  readonly playerId: string;
  /** Null for a game without zones: the field is left out then (their docs). */
  readonly zone: string | null;
}

export interface BuypinRoute {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly body?: string;
}

/** Rows of one page of the order list: their documented maximum. */
export const BUYPIN_ORDERS_PER_PAGE = 100;

function gamePath(game: string): string {
  // The type says so already; checked again because a path is built from it.
  if (!isBuypinGame(game)) throw new BuypinError('BAD_CALL');
  return `/games/${game}`;
}

export function routeOf(call: BuypinCall | BuypinOrderCall): BuypinRoute {
  switch (call.op) {
    case 'ME':
      return { method: 'GET', path: '/me' };
    case 'PRODUCTS':
      return { method: 'GET', path: `${gamePath(call.game)}/products` };
    case 'VALIDATE_PLAYER': {
      const player = { player_id: call.playerId };
      const body = call.zone === null ? player : { ...player, server_id: call.zone };
      return {
        method: 'POST',
        path: `${gamePath(call.game)}/validate-player`,
        body: JSON.stringify(body),
      };
    }
    case 'ORDERS':
      return { method: 'GET', path: '/orders?per_page=5' };
    case 'ORDER_LIST': {
      if (!Number.isSafeInteger(call.page) || call.page < 1) throw new BuypinError('BAD_CALL');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(call.dateFrom)) throw new BuypinError('BAD_CALL');
      const page = `page=${String(call.page)}&per_page=${String(BUYPIN_ORDERS_PER_PAGE)}`;
      return { method: 'GET', path: `/orders?${page}&date_from=${call.dateFrom}` };
    }
    case 'ORDER_STATUS':
      return {
        method: 'POST',
        path: `${gamePath(call.game)}/order/status`,
        body: JSON.stringify({ order_id: call.orderId }),
      };
    case 'CREATE_ORDER': {
      if (!isBuypinProductId(call.productId)) throw new BuypinError('BAD_CALL');
      const order = { product_id: call.productId, user_id: call.playerId };
      const body = call.zone === null ? order : { ...order, server: call.zone };
      return { method: 'POST', path: `${gamePath(call.game)}/order`, body: JSON.stringify(body) };
    }
  }
}
