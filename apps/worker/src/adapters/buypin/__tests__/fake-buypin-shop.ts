import { json, meAnswer } from './buypin-fakes';
import type { BuypinFetch } from '../buypin-http';

// A buypin.net that remembers: for the tests that run the whole payout core over the real adapter.
// Every order it takes is one more purchase from our balance, whatever it answers. Shapes: the
// published guide, and the ASSUMED order list (__fixtures__/orders.ts).

/** What happens to ONE purchase (a player id may have its own). */
export type ShopOrderPlan =
  | 'OK'
  /** Taken, then the connection dies: we never hear the id. */
  | 'LOST_ANSWER'
  /** Taken, then a 500. */
  | 'TAKEN_500'
  /** Not taken: 422 with BuyPin's own error body. */
  | 'REFUSED'
  /** Not taken: 403 with BuyPin's own error body, while the account looks fine. */
  | 'FORBIDDEN'
  /** Not taken: a proxy's HTML 403, while `GET /me` works. */
  | 'HTML_403'
  /** Not taken, and a 503 that does not say so. */
  | 'DOWN_503'
  /** Taken, and the answer has a shape nobody has seen. */
  | 'STRANGE';

export interface ShopOrder {
  readonly order_id: string;
  readonly product_id: string;
  readonly game_user_id: string;
  readonly game_zone_id: string | null;
  readonly created_at: string;
  status: string;
}

/** Plans without an end: good whatever today's date is. */
const LIFETIME = { tariff: { expires_at: null }, validation_tariff: { expires_at: null } };

interface OrderBody {
  readonly product_id: string;
  readonly user_id: string;
  readonly server?: string;
}

export class FakeBuypinShop {
  /** Everything it was paid for. */
  readonly orders: ShopOrder[] = [];
  /** Every POST .../order that reached it, taken or not. */
  purchases = 0;
  readonly plans = new Map<string, ShopOrderPlan>();
  /** The status a new order of this player has (default: completed). */
  readonly statuses = new Map<string, string>();
  price = 1.25;
  /** What `GET /me` says is left; a taken order costs its price. */
  balance = 1_000;
  /** GET /orders answers 503. */
  listDown = false;
  /** Awaited before a purchase is answered. */
  beforeAnswer: () => Promise<void> = () => Promise.resolve();

  ordersOf(player: string): readonly ShopOrder[] {
    return this.orders.filter((order) => order.game_user_id === player);
  }

  readonly fetch: BuypinFetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const body = init.body === undefined ? '' : await new Response(init.body).text();
    if (pathname.endsWith('/me')) return json(meAnswer({ balance: this.balance, shop: LIFETIME }));
    if (pathname.endsWith('/products')) return this.products();
    if (pathname.endsWith('/order/status')) {
      return this.status((JSON.parse(body) as { order_id: string }).order_id);
    }
    if (pathname.endsWith('/order')) return this.purchase(JSON.parse(body) as OrderBody);
    if (pathname.endsWith('/orders')) return this.list(Number(searchParams.get('page')));
    throw new Error('the fake shop was asked something else');
  };

  private products(): Response {
    const pack = { id: '60uc', name: '60 UC', currency: 'USD', is_active: true, stock: 9 };
    return json({ success: true, data: [{ ...pack, price: this.price }] });
  }

  private async purchase(body: OrderBody): Promise<Response> {
    this.purchases += 1;
    const plan = this.plans.get(body.user_id) ?? 'OK';
    if (plan === 'REFUSED') return json({ success: false, message: 'their words' }, 422);
    if (plan === 'FORBIDDEN') return json({ success: false, message: 'their words' }, 403);
    if (plan === 'HTML_403') return json('<html>denied</html>', 403);
    if (plan === 'DOWN_503') return json('<html>busy</html>', 503);
    const order: ShopOrder = {
      order_id: `S1-${String(Date.now())}-${String(this.orders.length)}`,
      product_id: body.product_id,
      game_user_id: body.user_id,
      game_zone_id: body.server ?? null,
      created_at: new Date().toISOString(),
      status: this.statuses.get(body.user_id) ?? 'completed',
    };
    this.orders.push(order);
    this.balance -= this.price;
    await this.beforeAnswer();
    if (plan === 'LOST_ANSWER') throw new TypeError('fetch failed');
    if (plan === 'TAKEN_500') return json({ success: false, message: 'their words' }, 500);
    if (plan === 'STRANGE') return json({ ok: true, order: order.order_id });
    const { order_id, product_id } = order;
    const data = { order_id, product_id, status: 'processing', pin_code: null, message: null };
    return json({ success: true, data }, 201);
  }

  private status(orderId: string): Response {
    const order = this.orders.find((known) => known.order_id === orderId);
    if (order === undefined) return json({ success: false, message: 'their words' }, 404);
    const data = { order_id: orderId, status: order.status, pin_code: null, message: null };
    return json({ success: true, data });
  }

  private list(page: number): Response {
    if (this.listDown) return json('busy', 503);
    const meta = { current_page: page, last_page: 1, per_page: 100, total: this.orders.length };
    return json({ success: true, data: [...this.orders].reverse(), meta });
  }
}
