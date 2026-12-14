import { randomBytes } from 'node:crypto';
import { AdminDashboardResponseSchema, type AdminDashboardResponse } from '@repo/shared';
import { nextTestTelegramId } from '../../../config/__tests__/test-telegram-id';
import { RedisService } from '../../../infra/redis/redis.service';
import { DASHBOARD_CACHE_PREFIX } from '../dashboard/admin-dashboard.cache';
import { useAdminE2e } from './admin-e2e.harness';
import { fixtureCatalog, fixtureQuote, moveOrder, paidOrder } from './admin-fixture-orders';
import { purgeFixtureCatalogAround } from './admin-fixture-purge';

const A = '/api/v1/admin';
const hex = (n: number): string => randomBytes(n).toString('hex');

// The dashboard's users block on the real app and database. The suite's users are dated in April
// 2001 (no other suite writes there; checked first), across the Tashkent midnight (19:00 UTC),
// at the exact edges of the window, and in the window before it. Totals before the window are
// read from the database, so rows of other suites (dated "now") never change the expectations.
const FROM = '2001-04-09T19:00:00.000Z'; // 2001-04-10 00:00 Tashkent
const TO = '2001-04-12T19:00:00.000Z'; // 2001-04-13 00:00 Tashkent (3 days)
const STAMPS = [
  '2001-04-05T10:00:00.000Z', // before the previous window
  '2001-04-07T00:00:00.000Z', // previous window [04-06 19:00Z, 04-09 19:00Z)
  FROM, // the first instant: in, day 04-10
  '2001-04-10T18:59:59.999Z', // 23:59:59.999 Tashkent: still 04-10
  '2001-04-10T19:00:00.000Z', // 00:00 Tashkent: 04-11
  TO, // the end is exclusive: out (day 04-13)
] as const;

describe('admin dashboard: users block (real app)', () => {
  const t = useAdminE2e();
  purgeFixtureCatalogAround(t, 'ug-');
  const userIds: string[] = [];
  let owner = '';
  let operator = '';
  let support = '';

  beforeAll(async () => {
    const db = t.db();
    // A killed earlier run may have left its April-2001 users (only this suite writes there; they
    // have no orders or payments, so a plain delete removes them on the *_test database).
    await db.user.deleteMany({
      where: { createdAt: { gte: new Date('2001-04-01'), lt: new Date('2001-05-01') } },
    });
    for (const stamp of STAMPS) {
      const user = await db.user.create({
        data: {
          telegramId: BigInt(nextTestTelegramId()),
          username: `ug_${hex(5)}`,
          referralCode: `ug${hex(6)}`,
          createdAt: new Date(stamp),
        },
      });
      userIds.push(user.id);
    }
    t.onClose(() => db.user.deleteMany({ where: { id: { in: userIds } } }));
    // A value cached by an earlier run of this suite within the TTL would hide this run's rows.
    const redis = t.app().get(RedisService).client;
    const keys = await redis.keys(`${DASHBOARD_CACHE_PREFIX}range:2001-*`);
    await redis.keys(`${DASHBOARD_CACHE_PREFIX}range:1999-*`).then((more) => keys.push(...more));
    if (keys.length > 0) await redis.del(...keys);
    owner = (await t.login(await t.newAdmin('OWNER'))).cookie;
    operator = (await t.login(await t.newAdmin('OPERATOR'))).cookie;
    support = (await t.login(await t.newAdmin('SUPPORT'))).cookie;
  });

  const dashboard = async (from: string, to: string, cookie = owner) => {
    const url = `${A}/dashboard?period=range&from=${from}&to=${to}`;
    const res = await t.request('GET', url, t.spa({ cookie }));
    return { status: res.statusCode, body: res.json<{ data: unknown }>() };
  };
  const read = async (
    from: string,
    to: string,
    cookie = owner,
  ): Promise<AdminDashboardResponse> => {
    const { status, body } = await dashboard(from, to, cookie);
    expect(status).toBe(200);
    return AdminDashboardResponseSchema.parse(body.data);
  };
  const before = (iso: string) =>
    t.db().user.count({ where: { createdAt: { lt: new Date(iso) } } });

  it('Tashkent days, both edges, the previous window and the running total', async () => {
    const base = await before(FROM);
    const data = await read(FROM, TO);
    expect(data.users).toEqual({
      totalCount: base + 3,
      previousPeriod: { from: '2001-04-06T19:00:00.000Z', to: FROM },
      previousNewCount: 1,
      buyersCount: 0,
      toppedUpCount: 0,
      growth: [
        { day: '2001-04-10', newCount: 2, totalCount: base + 2 },
        { day: '2001-04-11', newCount: 1, totalCount: base + 3 },
        { day: '2001-04-12', newCount: 0, totalCount: base + 3 },
      ],
    });
    expect(data.kpi.newUsersCount).toBe(3);
    // The same days as the revenue chart.
    expect(data.charts.revenue.map((row) => row.day)).toEqual(data.users.growth.map((r) => r.day));
    expect(data.users.totalCount).toBe(await before(TO));
  });

  it('a window ending 1 ms later takes the user at the old end, on the next Tashkent day', async () => {
    const to = '2001-04-12T19:00:00.001Z';
    const data = await read(FROM, to);
    expect(data.users.growth.map((row) => [row.day, row.newCount])).toEqual([
      ['2001-04-10', 2],
      ['2001-04-11', 1],
      ['2001-04-12', 0],
      ['2001-04-13', 1],
    ]);
    expect(data.kpi.newUsersCount).toBe(4);
    expect(data.users.totalCount).toBe(await before(to));
  });

  it('a window with no users: zero rows, the total is the users before it', async () => {
    const from = '1999-01-01T19:00:00.000Z';
    const to = '1999-01-03T19:00:00.000Z';
    const base = await before(from);
    const data = await read(from, to);
    expect(data.users).toEqual({
      totalCount: base,
      previousPeriod: { from: '1998-12-30T19:00:00.000Z', to: from },
      previousNewCount: 0,
      buyersCount: 0,
      toppedUpCount: 0,
      growth: [
        { day: '1999-01-02', newCount: 0, totalCount: base },
        { day: '1999-01-03', newCount: 0, totalCount: base },
      ],
    });
    expect(data.kpi.newUsersCount).toBe(0);
  });

  it('roles: OPERATOR reads the same block; SUPPORT and no session get the unknown-route 404', async () => {
    const asOwner = await read(FROM, TO);
    expect((await read(FROM, TO, operator)).users).toEqual(asOwner.users);
    expect((await dashboard(FROM, TO, support)).status).toBe(404);
    expect((await dashboard(FROM, TO, '')).status).toBe(404);
  });

  it('buyers: distinct users whose orders are still DELIVERED (two orders of one user count once)', async () => {
    const db = t.db();
    const catalog = await fixtureCatalog(db, 'ug-');
    // Store users with orders stay (Order_no_delete, Restrict), like the read world's users.
    const buyer = () =>
      db.user.create({
        data: {
          telegramId: BigInt(nextTestTelegramId()),
          username: `ug_${hex(5)}`,
          referralCode: `ug${hex(6)}`,
          wallet: { create: {} },
        },
      });
    const order = async (userId: string, to: 'DELIVERED' | 'REFUNDED') => {
      const quote = await fixtureQuote(db, catalog, userId, {
        priceTiyin: 1_600_000n,
        recipient: { username: 'ug_recipient' },
      });
      const { id } = await paidOrder(db, quote, 'ug-');
      await moveOrder(db, id, to);
      return id;
    };
    const [a, b, c] = [await buyer(), await buyer(), await buyer()];
    const ids = [
      await order(a.id, 'DELIVERED'),
      await order(a.id, 'DELIVERED'),
      await order(b.id, 'DELIVERED'),
      await order(c.id, 'REFUNDED'), // failed and refunded: never a buyer
    ];
    const rows = await db.order.findMany({
      where: { id: { in: ids } },
      select: { createdAt: true, deliveredAt: true },
    });
    const stamps = rows.flatMap((r) => [r.createdAt, r.deliveredAt ?? r.createdAt]);
    const from = new Date(Math.min(...stamps.map((d) => d.getTime())));
    const to = new Date(Math.max(...stamps.map((d) => d.getTime())) + 1);
    const data = await read(from.toISOString(), to.toISOString());
    // The window is this test's by the database clock; the expectation is read with Prisma's
    // DISTINCT (another code path than the endpoint's SQL), so a row of an earlier suite that a
    // clock step put inside the window cannot make the check flaky.
    const expected = await db.order.findMany({
      where: { status: 'DELIVERED', deliveredAt: { gte: from, lt: to } },
      distinct: ['userId'],
      select: { userId: true },
    });
    expect(expected.map((r) => r.userId)).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(expected.map((r) => r.userId)).not.toContain(c.id);
    expect(data.users.buyersCount).toBe(expected.length);
    expect(data.kpi.deliveredCount).toBeGreaterThanOrEqual(3);
    expect(data.kpi.deliveredCount).toBeGreaterThan(data.users.buyersCount);
  });

  it('orders per day: the database-stamped order lands on its Tashkent day; the end is exclusive', async () => {
    // Order.createdAt is stamped by the database (no backdating), so the windows are built around
    // the real stamp. The day expression itself is shared with the users buckets above
    // (tashkentDaySql), whose fixed April-2001 edges guard the offset.
    const db = t.db();
    const catalog = await fixtureCatalog(db, 'ug-');
    const user = await db.user.create({
      data: {
        telegramId: BigInt(nextTestTelegramId()),
        username: `ug_${hex(5)}`,
        referralCode: `ug${hex(6)}`,
        wallet: { create: {} },
      },
    });
    const quote = await fixtureQuote(db, catalog, user.id, {
      priceTiyin: 1_600_000n,
      recipient: { username: 'ug_recipient' },
    });
    const { id } = await paidOrder(db, quote, 'ug-');
    const { createdAt } = await db.order.findUniqueOrThrow({
      where: { id },
      select: { createdAt: true },
    });
    const at = createdAt.getTime();
    const day = new Date(at + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const created = (from: number, to: number) =>
      db.order.count({ where: { createdAt: { gte: new Date(from), lt: new Date(to) } } });

    const inside = await read(new Date(at).toISOString(), new Date(at + 1).toISOString());
    expect(inside.charts.revenue.map((row) => [row.day, row.ordersCount])).toEqual([
      [day, await created(at, at + 1)],
    ]);
    expect(inside.charts.revenue[0]?.ordersCount).toBeGreaterThanOrEqual(1);
    expect(inside.kpi.ordersCount).toBe(inside.charts.revenue[0]?.ordersCount);

    // A window ending at the stamp does not count the order.
    const earlier = await read(new Date(at - 60_000).toISOString(), new Date(at).toISOString());
    const sum = earlier.charts.revenue.reduce((total, row) => total + row.ordersCount, 0);
    expect(sum).toBe(await created(at - 60_000, at));
    expect(earlier.kpi.ordersCount).toBe(sum);
  });
});
