import { randomBytes } from 'node:crypto';
import { ACCESS_COOKIE_NAME } from '@repo/shared';
import { buildOrdersCatalog, type OrdersCatalog } from '../../orders/__tests__/orders-e2e.fixtures';
import { useAdminE2e } from './admin-e2e.harness';
import { heldWithAncientUpdate, heldWithoutEvent } from './admin-read-orders-queue.fixtures';
import { heldOrder, ordersUser, SENTINELS, tonOrder } from './admin-read-orders.fixtures';
import { orderLeaks } from './admin-read.scan';
import { checkRead } from './admin-read.schemas';

const A = '/api/v1/admin';
/** Older than any order another fixture writes: these two are the oldest HELD rows (CR #3). */
const NO_EVENT_AT = new Date('2000-01-02T00:00:00.000Z');
const ANCIENT_UPDATE_AT = new Date('2000-01-01T00:00:00.000Z');
type Row = Record<string, unknown>;
type Body = { data: unknown; meta?: Record<string, number> };

// GET /admin/orders and /admin/orders/review-queue (S10c, docs/04 «Admin → Buyurtmalar»): every
// role reads, no session is 404, every filter and `q`, limit <= 100, SUPPORT without cost or
// profit (D-78 (10)), the queue oldest first by the time each order ENTERED its status, the
// dashboard's HELD / NEEDS_REVIEW `since` from the same OrderEvent rows.
describe('admin read: orders list and review queue (real app)', () => {
  const t = useAdminE2e();
  let catalog: OrdersCatalog;
  let user: { id: string; username: string };
  let delivered = { orderId: '', txHash: '' as string | null };
  let review = '';
  let heldOld = '';
  let heldNew = '';
  let noEvent = '';
  let ancientUpdate = '';
  const cookies: Record<'OWNER' | 'OPERATOR' | 'SUPPORT', string> = {
    OWNER: '',
    OPERATOR: '',
    SUPPORT: '',
  };

  beforeAll(async () => {
    catalog = await buildOrdersCatalog(t.db(), randomBytes(4).toString('hex'));
    user = await ordersUser(t.db());
    delivered = await tonOrder(t.db(), catalog, user.id, {
      network: 'mainnet',
      transfer: 'CONFIRMED',
      ton: () => ({}),
      end: 'DELIVERED',
    });
    review = (
      await tonOrder(t.db(), catalog, user.id, {
        network: 'testnet',
        transfer: 'EXPIRED',
        ton: () => ({}),
        end: 'NEEDS_REVIEW',
      })
    ).orderId;
    heldOld = await heldOrder(t.db(), catalog, user.id);
    heldNew = await heldOrder(t.db(), catalog, user.id);
    // Their own user: the filter and q tests count `user`'s orders.
    const queueUser = await ordersUser(t.db());
    noEvent = await heldWithoutEvent(t.db(), catalog, queueUser.id, NO_EVENT_AT);
    ancientUpdate = await heldWithAncientUpdate(t.db(), catalog, queueUser.id, ANCIENT_UPDATE_AT);
    for (const role of ['OWNER', 'OPERATOR', 'SUPPORT'] as const) {
      cookies[role] = (await t.login(await t.newAdmin(role))).cookie;
    }
  });

  const get = async (url: string, cookie = cookies.OWNER) => {
    const res = await t.request('GET', url, t.spa({ cookie }));
    checkRead(url, res.statusCode, res.json());
    return { status: res.statusCode, body: res.json<Body>() };
  };
  const rows = (body: Body): Row[] => (Array.isArray(body.data) ? (body.data as Row[]) : []);
  /** `ids` as the list sorts them (createdAt desc, id desc), by the database's own stamps. */
  const newestFirst = async (ids: readonly string[]): Promise<string[]> => {
    const found = await t.db().order.findMany({
      where: { id: { in: [...ids] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
    return found.map((o) => o.id);
  };

  it('every role reads the three routes (200); without a session all are 404', async () => {
    const urls = [`${A}/orders`, `${A}/orders/review-queue`, `${A}/orders/${delivered.orderId}`];
    for (const url of urls) {
      for (const role of ['OWNER', 'OPERATOR', 'SUPPORT'] as const) {
        expect([url, role, (await get(url, cookies[role])).status]).toEqual([url, role, 200]);
      }
      const anonymous = await t.request('GET', url, t.spa());
      expect([url, anonymous.statusCode]).toEqual([url, 404]);
    }
    expect((await get(`${A}/orders/cm0000000000000000000none`)).status).toBe(404);
    expect((await get(`${A}/orders/..%2Fetc`)).status).toBe(404);
  });

  it('filters: user, status (one and several), product, adapter, total range, dates', async () => {
    const by = async (query: string) =>
      rows((await get(`${A}/orders?userId=${user.id}&${query}`)).body).map((r) => r['id']);
    const all = [heldNew, heldOld, review, delivered.orderId];
    expect(await by('limit=100')).toEqual(await newestFirst(all));
    expect(await by('status=HELD')).toEqual(await newestFirst([heldNew, heldOld]));
    expect(await by('status=DELIVERED,NEEDS_REVIEW')).toEqual(
      await newestFirst([review, delivered.orderId]),
    );
    expect(await by(`productId=${catalog.productId}`)).toHaveLength(4);
    expect(await by('adapter=FRAGMENT')).toEqual(await newestFirst([review, delivered.orderId]));
    expect(await by('adapter=SUPPLIER_X')).toEqual([]);
    expect(await by('minTiyin=550000&maxTiyin=550000')).toHaveLength(4);
    expect(await by('minTiyin=550001')).toEqual([]);
    expect(await by('to=2020-01-01T00:00:00.000Z')).toEqual([]);
    expect(await by('from=2020-01-01T00:00:00.000Z')).toHaveLength(4);
  });

  it('q: #number, @username (any case), a TON tx hash (any case); nothing else matches', async () => {
    const order = await t.db().order.findUniqueOrThrow({
      where: { id: delivered.orderId },
      select: { number: true },
    });
    const q = async (value: string) =>
      rows((await get(`${A}/orders?q=${encodeURIComponent(value)}`)).body).map((r) => r['id']);
    expect(await q(`#${String(order.number)}`)).toEqual([delivered.orderId]);
    expect(await q(String(order.number))).toEqual([delivered.orderId]);
    expect(await q(`@${user.username.toUpperCase()}`)).toHaveLength(4);
    expect(await q((delivered.txHash ?? '').toUpperCase())).toEqual([delivered.orderId]);
    expect(await q(delivered.txHash ?? '')).toEqual([delivered.orderId]);
    expect(await q('nothing-like-this')).toEqual([]);
  });

  it('limit 100 is fine, 101 / 0 / unknown keys are 400; pagination meta', async () => {
    expect((await get(`${A}/orders?limit=100`)).status).toBe(200);
    const bads = [
      'limit=101',
      'limit=0',
      'nope=1',
      'minTiyin=2&maxTiyin=1',
      'status=NOPE',
      // SA #5: a valid ISO string Postgres cannot take is a 400, never a 500.
      'from=0000-01-01T00:00:00.000Z',
      'to=0000-01-01T00:00:00.000Z',
      'to=2101-01-01T00:00:00.000Z',
    ];
    for (const bad of bads) {
      expect([bad, (await get(`${A}/orders?${bad}`)).status]).toEqual([bad, 400]);
    }
    expect((await get(`${A}/orders/review-queue?limit=101`)).status).toBe(400);
    const page2 = await get(`${A}/orders?userId=${user.id}&limit=3&page=2`);
    const sorted = await newestFirst([heldNew, heldOld, review, delivered.orderId]);
    expect(rows(page2.body).map((r) => r['id'])).toEqual(sorted.slice(3));
    expect(page2.body.meta).toEqual({ page: 2, limit: 3, total: 4 });
  });

  it('SUPPORT gets null cost and profit; OWNER and OPERATOR the values (D-78 (10))', async () => {
    const url = `${A}/orders?userId=${user.id}&status=DELIVERED`;
    const support = rows((await get(url, cookies.SUPPORT)).body)[0];
    expect([support?.['costMinor'], support?.['profitTiyin']]).toEqual([null, null]);
    for (const role of ['OWNER', 'OPERATOR'] as const) {
      const row = rows((await get(url, cookies[role])).body)[0];
      expect([role, row?.['costMinor']]).toEqual([role, '123456789']);
      expect(typeof row?.['profitTiyin']).toBe('string');
    }
    const tab = rows((await get(`${A}/users/${user.id}/orders`, cookies.SUPPORT)).body);
    expect(tab.every((r) => r['costMinor'] === null && r['profitTiyin'] === null)).toBe(true);
    const list = await get(`${A}/orders?userId=${user.id}&limit=100`, cookies.SUPPORT);
    expect(orderLeaks(list.body, SENTINELS)).toEqual([]);
  });

  it('review queue: oldest entered first, enteredAt = the OrderEvent, ageSec from it', async () => {
    const found: Row[] = [];
    let previous = '';
    for (let page = 1; page <= 50; page += 1) {
      const res = await get(`${A}/orders/review-queue?status=HELD&limit=100&page=${String(page)}`);
      const items = rows(res.body);
      for (const item of items) {
        const at = String(item['enteredAt']);
        expect(at >= previous).toBe(true);
        previous = at;
        if (item['id'] === heldOld || item['id'] === heldNew) found.push(item);
      }
      if (items.length < 100) break;
    }
    const events = await t.db().orderEvent.findMany({
      where: { orderId: { in: [heldOld, heldNew] }, to: 'HELD' },
      orderBy: [{ createdAt: 'asc' }, { orderId: 'asc' }],
    });
    expect(found.map((r) => r['id'])).toEqual(events.map((e) => e.orderId));
    const event = events[0];
    if (event === undefined) throw new Error('no HELD event');
    expect(found[0]?.['enteredAt']).toBe(event.createdAt.toISOString());
    // The row was written after it entered HELD (fixture): the queue shows the event, not that.
    const row = await t.db().order.findUniqueOrThrow({
      where: { id: event.orderId },
      select: { updatedAt: true },
    });
    expect(row.updatedAt.getTime()).toBeGreaterThan(event.createdAt.getTime());
    expect(found[0]?.['enteredAt']).not.toBe(row.updatedAt.toISOString());
    const expectedAge = Math.floor((t.clock.now().getTime() - event.createdAt.getTime()) / 1000);
    expect(Math.abs(Number(found[0]?.['ageSec']) - Math.max(0, expectedAge))).toBeLessThanOrEqual(
      1,
    );
    const reviews = rows(
      (await get(`${A}/orders/review-queue?status=NEEDS_REVIEW&limit=100`)).body,
    );
    expect(reviews.every((r) => r['status'] === 'NEEDS_REVIEW')).toBe(true);
  });

  it('review queue: SUPPORT gets null cost and profit, OWNER the cost (D-78 (10), CR #10)', async () => {
    const queued = async (role: 'OWNER' | 'SUPPORT'): Promise<Row | undefined> => {
      for (let page = 1; page <= 50; page += 1) {
        const url = `${A}/orders/review-queue?status=HELD&limit=100&page=${String(page)}`;
        const items = rows((await get(url, cookies[role])).body);
        const mine = items.find((item) => item['id'] === heldOld);
        if (mine !== undefined || items.length < 100) return mine;
      }
      return undefined;
    };
    const support = await queued('SUPPORT');
    expect([support?.['id'], support?.['costMinor'], support?.['profitTiyin']]).toEqual([
      heldOld,
      null,
      null,
    ]);
    expect((await queued('OWNER'))?.['costMinor']).toBe('123456789');
  });

  it('dashboard HELD / NEEDS_REVIEW alerts: since = the oldest entry into the status (OrderEvent)', async () => {
    const res = await get(`${A}/dashboard?period=today`);
    const alerts = (res.body.data as { alerts: Row[] }).alerts;
    for (const [kind, status] of [
      ['ORDERS_HELD', 'HELD'],
      ['ORDERS_NEEDS_REVIEW', 'NEEDS_REVIEW'],
    ] as const) {
      const orders = await t.db().order.findMany({
        where: { status },
        select: {
          updatedAt: true,
          events: { where: { to: status }, select: { createdAt: true } },
        },
      });
      // An order without an event into its status (heldWithoutEvent) falls back to updatedAt,
      // as the query does; never Math.max() of nothing.
      const entered = orders.map((o) =>
        o.events.length === 0
          ? o.updatedAt.getTime()
          : Math.max(...o.events.map((e) => e.createdAt.getTime())),
      );
      const alert = alerts.find((a) => a['kind'] === kind);
      expect([kind, orders.length > 0]).toEqual([kind, true]);
      expect(alert?.['count']).toBe(orders.length);
      expect(alert?.['since']).toBe(new Date(Math.min(...entered)).toISOString());
    }
  });

  it('a HELD order with no event: queue enteredAt = updatedAt, dashboard since = that instant (CR #3)', async () => {
    const queue: Row[] = [];
    for (let page = 1; page <= 50; page += 1) {
      const url = `${A}/orders/review-queue?status=HELD&limit=100&page=${String(page)}`;
      const items = rows((await get(url)).body);
      queue.push(...items);
      if (items.length < 100) break;
    }
    // Only this run's two rows: orders of earlier runs stay in the database (the harness never
    // deletes orders) with the same instants, so the head of the queue is not ours to pin.
    const at = (id: string) => queue.findIndex((r) => r['id'] === id);
    const noEventAt = at(noEvent);
    expect(noEventAt).toBeGreaterThanOrEqual(0);
    // The event-less order waits since its updatedAt; nothing before it entered later.
    expect(queue[noEventAt]?.['enteredAt']).toBe(NO_EVENT_AT.toISOString());
    for (const row of queue.slice(0, noEventAt)) {
      expect(String(row['enteredAt']) <= NO_EVENT_AT.toISOString()).toBe(true);
    }
    // The order with an event keeps the event's time, never its older updatedAt, so it queues
    // after the event-less one.
    const event = await t.db().orderEvent.findFirstOrThrow({
      where: { orderId: ancientUpdate, to: 'HELD' },
      select: { createdAt: true },
    });
    expect(queue[at(ancientUpdate)]?.['enteredAt']).toBe(event.createdAt.toISOString());
    expect(at(ancientUpdate)).toBeGreaterThan(noEventAt);
    // The dashboard: exactly the event-less orders' updatedAt (earlier runs' ones share it);
    // reading updatedAt for every order would report ANCIENT_UPDATE_AT instead.
    const res = await get(`${A}/dashboard?period=today`);
    const alerts = (res.body.data as { alerts: Row[] }).alerts;
    const held = alerts.find((a) => a['kind'] === 'ORDERS_HELD');
    expect(held?.['since']).toBe(NO_EVENT_AT.toISOString());
  });

  it('regression: a store user still gets 404 for another user’s order (GET /orders/:id)', async () => {
    const access = await t.loginUser();
    const res = await t.request('GET', `/api/v1/orders/${delivered.orderId}`, {
      cookie: `${ACCESS_COOKIE_NAME}=${access}`,
    });
    expect(res.statusCode).toBe(404);
  });
});
