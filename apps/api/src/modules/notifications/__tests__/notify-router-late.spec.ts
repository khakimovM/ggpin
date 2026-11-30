import { Logger } from '@nestjs/common';
import { alertRef, type NotifyJob, type NotifySource } from '@repo/shared';
import { ROUTER_NOW, captureErrors, jobOf, setup } from './notify-router.test-fixtures';

// P11-S6 SA M-1 (round 5): a late (stale-ref) CRITICAL owner alert without a subject row is still
// delivered with its own text, at most once per source, kind and api hour (an api-owned SET NX);
// every other stale job stays a warning and completes (CR #3, round 4).
const HOUR = 3_600_000;
const longAgo = new Date(ROUTER_NOW.getTime() - 5 * HOUR);
const API_HOUR = Math.floor(ROUTER_NOW.getTime() / HOUR);

const alert = (
  name: 'listenerStopped' | 'foreignChat' | 'accountBound',
  refId: string,
): NotifyJob => ({
  kind: 'OWNER_ALERT',
  alert: name,
  refId,
});
const stopped = alert('listenerStopped', alertRef.listenerStopped('ACCOUNT_UNBOUND', longAgo));
const foreign = alert('foreignChat', alertRef.foreignChat('HUMO_BOT', longAgo));

describe('NotifyRouter: late critical alerts', () => {
  let warned: string[] = [];
  let errors: string[] = [];

  beforeEach(() => {
    errors = captureErrors();
    warned = [];
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
      warned.push(String(message));
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it.each<[NotifyJob, NotifySource]>([
    [stopped, 'bankfeed'],
    [foreign, 'bankfeed'],
  ])(
    '%j from %s: delivered once this hour with its own text, then warned',
    async (data, source) => {
      const t = setup({ verdict: 'stale-ref' });
      expect(await t.run(jobOf(data), source)).toBe('queued');
      expect(t.handled.map((h): unknown => h.job.data)).toEqual([data]);
      expect(t.claimed).toEqual([
        `${source}:${data.kind === 'OWNER_ALERT' ? data.alert : ''}:${String(API_HOUR)}`,
      ]);
      expect(warned[0]).toContain('outcome=late-critical');
      // A second late one of the same kind in the same api hour (another refId, same claim key).
      const again = { ...data, refId: data.refId.replace(/\d+$/, (h) => String(Number(h) - 1)) };
      expect(await t.run(jobOf(again), source)).toBe('dropped-stale');
      expect(t.handled).toHaveLength(1);
      expect(errors).toEqual([]);
    },
  );

  it('a non-critical row-less alert stays a warning (no claim)', async () => {
    const t = setup({ verdict: 'stale-ref' });
    const bound = alert('accountBound', alertRef.accountBound(longAgo));
    expect(await t.run(jobOf(bound), 'bankfeed')).toBe('dropped-stale');
    expect(t.claimed).toEqual([]);
    expect(t.handled).toEqual([]);
  });

  it('a stale notice (a customer row) is never re-sent', async () => {
    const t = setup({ verdict: 'stale-notice' });
    const topup: NotifyJob = { kind: 'TOPUP_CREDITED', refId: 'paymenta1b2c3d4e5f6g7h8i9' };
    expect(await t.run(jobOf(topup), 'bankfeed')).toBe('dropped-stale');
    expect(t.claimed).toEqual([]);
  });

  it('a critical alert with a subject row (needsReview _lock_) is not re-sent late', async () => {
    const t = setup({ verdict: 'stale-ref' });
    const lock: NotifyJob = {
      kind: 'OWNER_ALERT',
      alert: 'needsReview',
      refId: `ordera1b2c3d4e5f6g7h8i9_lock_${String(API_HOUR - 5)}`,
    };
    expect(await t.run(jobOf(lock), 'fulfillment')).toBe('dropped-stale');
    expect(t.claimed).toEqual([]);
  });

  // CR #1 / SA R5-1 (round 6): the claim holds the job id. Its enqueue fails once (Redis), the job
  // retries and still gets through; another late job of that kind and hour does not.
  it('a late critical alert whose enqueue failed once is delivered on the retry', async () => {
    const t = setup({ verdict: 'stale-ref', failFirst: 1 });
    await expect(t.run(jobOf(stopped), 'bankfeed')).rejects.toThrow('ECONNRESET');
    expect(await t.run(jobOf(stopped), 'bankfeed')).toBe('queued');
    const other = alert('listenerStopped', alertRef.listenerStopped('BANNED', longAgo));
    expect(await t.run(jobOf(other), 'bankfeed')).toBe('dropped-stale');
    expect(t.handled.map((h): unknown => h.job.data)).toEqual([stopped]);
  });

  it('a claim already taken (by another replica): dropped with a warning', async () => {
    const claims = new Map([[`bankfeed:listenerStopped:${String(API_HOUR)}`, 'another-job']]);
    const t = setup({ verdict: 'stale-ref', claims });
    expect(await t.run(jobOf(stopped), 'bankfeed')).toBe('dropped-stale');
    expect(t.handled).toEqual([]);
  });
});
