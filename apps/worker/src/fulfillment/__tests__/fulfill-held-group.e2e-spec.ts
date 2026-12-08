import { latestHeldAtMs } from '../../ton/held-at';
import { attemptsOf, orderRow } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';
import { heldAlertJob } from './held-alert.fixtures';

// K6 (S6 audit M-1 (a), SA L-5): orders held for the same reason within one hour share ONE owner
// alert, but no held order is left without one: each order's own grouped alert id (reason + the
// hour of its HELD event) is queued, each order keeps its own "being checked" notice and stays
// HELD, so it is listed by the admin review queue (status NEEDS_REVIEW | HELD, the api's
// AdminReviewQueueRepository; the api e2e admin-review-queue-held-group proves that side).

const t = useFulfillE2e();
const HOUR_MS = 3_600_000;

describe('fulfill-order: grouped held alerts (K6)', () => {
  it('three orders held for PRICE_ABOVE_MAX: one alert per hour, every order covered and HELD', async () => {
    const fixtures = [await t.order(), await t.order(), await t.order()];
    for (const fixture of fixtures) {
      t.script.set(fixture.orderId, 'PRICE_UP');
      await expect(t.main.service.run(fixture.orderId, { finalAttempt: false })).resolves.toBe(
        'DONE',
      );
    }
    const alertIds = new Set<string>();
    const hours = new Set<number>();
    for (const { orderId } of fixtures) {
      expect(await orderRow(t.db, orderId)).toEqual(
        expect.objectContaining({ status: 'HELD', statusReason: 'PRICE_ABOVE_MAX' }),
      );
      expect(await attemptsOf(t.db, orderId)).toHaveLength(0);
      // The customer hears about every order; the owner's alert of the order's hold is queued.
      expect(await t.hasJob({ kind: 'ORDER_REVIEW', refId: orderId })).toBe(true);
      const alert = await heldAlertJob(t.db, orderId, 'PRICE_ABOVE_MAX');
      expect(await t.hasJob(alert)).toBe(true);
      alertIds.add(alert.refId);
      // The alert's time is the HELD event's own, read back exactly (epoch ms, docs/06 L1).
      const event = await t.db.orderEvent.findFirstOrThrow({
        where: { orderId, to: 'HELD' },
        select: { createdAt: true },
      });
      const heldAtMs = await latestHeldAtMs(t.db, orderId);
      expect(heldAtMs).toBe(event.createdAt.getTime());
      hours.add(Math.floor(heldAtMs / HOUR_MS));
    }
    // One alert id per hour the holds fell in (one, unless the run crossed an hour boundary).
    expect(alertIds.size).toBe(hours.size);
    expect(alertIds.size).toBeLessThan(fixtures.length);
  });

  it('a replay of each held order re-adds the same grouped id (no new alert per order)', async () => {
    const fixture = await t.order();
    t.script.set(fixture.orderId, 'PRICE_UP');
    await t.main.service.run(fixture.orderId, { finalAttempt: false });
    const alert = await heldAlertJob(t.db, fixture.orderId, 'PRICE_ABOVE_MAX');
    const queuedAt = await t.jobQueuedAt(alert);
    expect(queuedAt).not.toBeNull();
    await expect(t.main.service.run(fixture.orderId, { finalAttempt: false })).resolves.toBe(
      'REPLAYED',
    );
    // BullMQ kept the first job: the owner hears this reason and hour once.
    expect(await t.jobQueuedAt(alert)).toBe(queuedAt);
  });
});
