import { randomBytes } from 'node:crypto';
import { heldAlertRef } from '@repo/shared';
import { FulfillmentAlertRenderer } from '../../notifications/fulfillment-alert.renderer';
import { WorkerNotifyGuard } from '../../notifications/notify-worker-guard';
import { buildOrdersCatalog } from '../../orders/__tests__/orders-e2e.fixtures';
import { useAdminE2e } from './admin-e2e.harness';
import { heldOrder, ordersUser } from './admin-read-orders.fixtures';

const A = '/api/v1/admin';

// K6 (S6 audit M-1 (a)): the owner's `held` alert is one per hold reason and hour, not one per
// order. Proof that no held order goes unseen: every order HELD for that reason is listed by the
// review queue (GET /admin/orders/review-queue), and the grouped alert's text counts them all
// (the api reads the count itself, the worker's refId names only the reason and the hour).
describe('K6: grouped held alert, every held order in the review queue (real app)', () => {
  const t = useAdminE2e();

  it('three LOW_BALANCE holds in one hour: one alert text counting all, all three in the queue', async () => {
    const catalog = await buildOrdersCatalog(t.db(), randomBytes(4).toString('hex'));
    const user = await ordersUser(t.db());
    const held = [
      await heldOrder(t.db(), catalog, user.id),
      await heldOrder(t.db(), catalog, user.id),
      await heldOrder(t.db(), catalog, user.id),
    ];
    const cookie = (await t.login(await t.newAdmin('OPERATOR'))).cookie;
    const listed = new Set<string>();
    for (let page = 1; page <= 50; page += 1) {
      const url = `${A}/orders/review-queue?status=HELD&limit=100&page=${String(page)}`;
      const res = await t.request('GET', url, t.spa({ cookie }));
      expect(res.statusCode).toBe(200);
      const items = res.json<{ data: { id: string }[] }>().data;
      for (const item of items) listed.add(item.id);
      if (items.length < 100) break;
    }
    for (const orderId of held) expect(listed.has(orderId)).toBe(true);

    const event = await t.db().orderEvent.findFirstOrThrow({
      where: { orderId: held[0], to: 'HELD' },
      select: { createdAt: true },
    });
    const total = await t.db().order.count({
      where: { status: 'HELD', statusReason: 'LOW_BALANCE' },
    });
    expect(total).toBeGreaterThanOrEqual(held.length);
    const renderer = t.app().get(FulfillmentAlertRenderer, { strict: false });
    const text = await renderer.render(
      'held',
      heldAlertRef('LOW_BALANCE', event.createdAt.getTime()),
    );
    expect(text).toContain(`HELD: ${String(total)} ta`);
    expect(text).toContain('hamyonda TON yetarli emas');
    // The grouped text names no order: each one is found in the queue, not in the alert.
    for (const orderId of held) expect(text).not.toContain(orderId);
    // K6 review #1: the guard lets the grouped alert through on the real database because orders
    // are HELD for its reason now (a subject, so the row-less hourly cap never applies to it).
    const guard = t.app().get(WorkerNotifyGuard, { strict: false });
    const job = {
      kind: 'OWNER_ALERT',
      alert: 'held',
      refId: heldAlertRef('LOW_BALANCE', t.clock.now().getTime()),
    } as const;
    expect(await guard.check(job)).toBe('ok');
  });
});
