import { heldAlertRef, type NotifyJob, type WorkerRefTable } from '@repo/shared';
import type { NotifyWorkerFactsRepository } from '../notify-worker-facts.repository';
import { WorkerNotifyGuard } from '../notify-worker-guard';

// K6 (review variant (a), CR delta variant (a), SA K6-L2/L3): a grouped `held` alert names one of
// the six HELD reasons and the hour of the hold. The guard reads nothing for it and renders it even
// when no order is HELD any more (a dropped id would stay in the 30-day dedupe and silence a later
// hold of that reason and hour). Its hour must lie from 25 hours back to 1 hour ahead of the api
// clock: older is stale, further ahead is refused.
const NOW = new Date('2030-01-01T09:30:00.000Z');
const HOUR = 3_600_000;
const held = (refId: string): NotifyJob => ({ kind: 'OWNER_ALERT', alert: 'held', refId });
const at = (hours: number) => heldAlertRef('LOW_BALANCE', NOW.getTime() + hours * HOUR);

function guard() {
  const reads: string[] = [];
  const facts = {
    exists: (table: WorkerRefTable, id: string) => {
      reads.push(`${table}:${id}`);
      return Promise.resolve(false);
    },
  };
  const g = new WorkerNotifyGuard(facts as unknown as NotifyWorkerFactsRepository, {
    now: () => NOW,
  });
  return { check: (job: NotifyJob) => g.check(job), reads };
}

describe('WorkerNotifyGuard: grouped held alerts (K6)', () => {
  it('ok with no order HELD for the reason (count 0 in the text), and nothing is read', async () => {
    const g = guard();
    expect(await g.check(held(at(0)))).toBe('ok');
    expect(await g.check(held(heldAlertRef('NO_ADAPTER', NOW.getTime())))).toBe('ok');
    expect(g.reads).toEqual([]);
  });

  it('the hour window: 25 hours back and 1 ahead are current; -26 stale; +2 refused', async () => {
    const g = guard();
    expect(await g.check(held(at(-25)))).toBe('ok');
    expect(await g.check(held(at(1)))).toBe('ok');
    expect(await g.check(held(at(-26)))).toBe('stale-ref');
    expect(await g.check(held(at(2)))).toBe('bad-ref');
    expect(await g.check(held(at(-24 * 30)))).toBe('stale-ref');
    expect(g.reads).toEqual([]);
  });

  it('refuses a made-up or non-HELD reason and an order-shaped ref', async () => {
    const g = guard();
    for (const refId of [
      'EVIL_525969',
      'HELD_EXPIRED_525969',
      'RECIPIENT_GONE_525969',
      'ordera1b2c3d4e5f6g7h8i9_othera1b2c3d4e5f6g7h8i9j',
    ]) {
      expect(await g.check(held(refId))).toBe('bad-ref');
    }
    expect(g.reads).toEqual([]);
  });
});
