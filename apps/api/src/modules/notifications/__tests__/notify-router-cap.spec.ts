import { Logger } from '@nestjs/common';
import { ROWLESS_WORKER_ALERTS, alertRef, notifyJobId, type NotifyJob } from '@repo/shared';
import { ROWLESS_HONEST_HOURLY_MAX, rowlessHourlyLimit } from '../notify-rowless-caps';
import {
  ROUTER_NOW,
  captureErrors,
  jobOf,
  reviewResolved,
  setup,
  topup,
} from './notify-router.test-fixtures';

// P11-S6 round 5 (item 7) and round 6 (CR #1, SA R5-1, R5-2): a current row-less owner alert of a
// worker role renders for at most rowlessHourlyLimit(kind) distinct jobs per source, kind and api
// hour; the rest is a warning and the job completes. The cap holds job ids, so a job that was let
// through and then failed (a DB outage while it renders, one partner's enqueue) passes again on
// its retry. Alerts about a row and customer notices are not counted.
const HOUR = 3_600_000;
const API_HOUR = Math.floor(ROUTER_NOW.getTime() / HOUR);
const down = (n: number): NotifyJob => ({
  kind: 'OWNER_ALERT',
  alert: 'listenerDown',
  refId: alertRef.listenerDown(new Date(ROUTER_NOW.getTime() - n * 60_000), ROUTER_NOW),
});
// Every honest bankChatAnomaly ref of the hours before, of and after the api hour (3 x 2 x 3 = 18).
const anomalies: NotifyJob[] = [-1, 0, 1].flatMap((h) =>
  ['HUMO_BOT', 'UZCARD_BOT'].flatMap((bot) =>
    ['OUTGOING', 'FOREIGN_SENDER', 'NOT_BOT'].map((reason): NotifyJob => ({
      kind: 'OWNER_ALERT',
      alert: 'bankChatAnomaly',
      refId: `${bot}_${reason}_${String(API_HOUR + h)}`,
    })),
  ),
);

describe('rowlessHourlyLimit (SA R5-2)', () => {
  it('names every row-less worker alert and nothing else', () => {
    expect(Object.keys(ROWLESS_HONEST_HOURLY_MAX).sort()).toEqual(
      [...ROWLESS_WORKER_ALERTS].sort(),
    );
  });

  it('is max(6, 2 x the honest hourly maximum)', () => {
    expect(rowlessHourlyLimit('bankChatAnomaly')).toBe(12);
    expect(rowlessHourlyLimit('listenerStopped')).toBe(12);
    expect(rowlessHourlyLimit('listenerDown')).toBe(6);
    // 18 pairs of scope and cause, BUYPIN's three among them; 6 causes of a supplier that is down.
    expect(rowlessHourlyLimit('priceSourceRefused')).toBe(36);
    expect(rowlessHourlyLimit('supplierAdapterDown')).toBe(12);
    expect(rowlessHourlyLimit('newAuthorization')).toBe(6);
    // Stage 2: three causes (SHAPE, PAYEE, CONFIG) a day; a row alert is never capped here.
    expect(ROWLESS_HONEST_HOURLY_MAX['fragmentAdapterDown']).toBe(3);
    expect(rowlessHourlyLimit('fragmentAdapterDown')).toBe(6);
    expect(ROWLESS_WORKER_ALERTS).not.toContain('fragmentConfirmFailed');
    for (const kind of ROWLESS_WORKER_ALERTS) {
      const honest = ROWLESS_HONEST_HOURLY_MAX[kind] ?? 0;
      expect(rowlessHourlyLimit(kind)).toBe(Math.max(6, 2 * honest));
    }
  });
});

describe('NotifyRouter: hourly cap on row-less worker alerts', () => {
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

  it('6 distinct listenerDown jobs an hour render; the 7th is warned and completes', async () => {
    const t = setup();
    for (let n = 1; n <= 6; n += 1) {
      expect(await t.run(jobOf(down(n)), 'bankfeed')).toBe('queued');
    }
    expect(await t.run(jobOf(down(99)), 'bankfeed')).toBe('dropped-capped');
    expect(t.handled).toHaveLength(6);
    expect(t.caps.get(`bankfeed:listenerDown:${String(API_HOUR)}`)?.size).toBe(6);
    expect(warned).toEqual([expect.stringContaining('outcome=capped queue=notify-bankfeed')]);
    expect(errors).toEqual([]);
  });

  it('bankChatAnomaly: 12 distinct jobs render (an hour-edge backlog of 2 x 6), the 13th is capped', async () => {
    const t = setup();
    const outcomes: string[] = [];
    for (const data of anomalies.slice(0, 13)) outcomes.push(await t.run(jobOf(data), 'bankfeed'));
    expect(outcomes.slice(0, 12)).toEqual(Array.from({ length: 12 }, () => 'queued'));
    expect(outcomes[12]).toBe('dropped-capped');
    expect(t.limits.every((limit) => limit === 12)).toBe(true);
  });

  // CR #1 / SA R5-1: the alert renders from the database and the DB is down for 10 attempts. Each is
  // a retry of the SAME job: it keeps its one slot and renders once the DB is back.
  it('one job failing 10 times (DB down) keeps its single slot and renders on the 11th try', async () => {
    const t = setup({ failFirst: 10 });
    const job = jobOf(down(1));
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await expect(t.run(job, 'bankfeed')).rejects.toThrow('ECONNRESET');
    }
    expect(await t.run(job, 'bankfeed')).toBe('queued');
    expect(t.caps.get(`bankfeed:listenerDown:${String(API_HOUR)}`)).toEqual(
      new Set([notifyJobId(down(1))]),
    );
    for (let n = 2; n <= 6; n += 1) expect(await t.run(jobOf(down(n)), 'bankfeed')).toBe('queued');
  });

  // Multi-owner fan-out: one partner's enqueue fails and the job retries; the retry is no new job.
  it('a fan-out retry of a job that holds a slot renders even when the hour is full', async () => {
    const t = setup({ failFirst: 1 });
    await expect(t.run(jobOf(down(1)), 'bankfeed')).rejects.toThrow('ECONNRESET');
    for (let n = 2; n <= 6; n += 1) expect(await t.run(jobOf(down(n)), 'bankfeed')).toBe('queued');
    expect(await t.run(jobOf(down(1)), 'bankfeed')).toBe('queued');
    expect(await t.run(jobOf(down(7)), 'bankfeed')).toBe('dropped-capped');
  });

  it('counts per kind: another row-less kind still has its own slots', async () => {
    const t = setup();
    for (let n = 1; n <= 7; n += 1) await t.run(jobOf(down(n)), 'bankfeed');
    const stopped: NotifyJob = {
      kind: 'OWNER_ALERT',
      alert: 'listenerStopped',
      refId: alertRef.listenerStopped('REVOKED', ROUTER_NOW),
    };
    expect(await t.run(jobOf(stopped), 'bankfeed')).toBe('queued');
  });

  // K6 review #1: a grouped `held` alert names the orders HELD for its reason (a subject), so a
  // backlog after an api outage (6 reasons x the hours before, of and after) is never capped.
  it('a backlog of 13 grouped held alerts from fulfillment all render, none counted', async () => {
    const t = setup();
    const reasons = ['PRICE_ABOVE_MAX', 'NO_ADAPTER', 'LIMIT_PER_ORDER', 'LIMIT_DAILY'];
    const backlog: NotifyJob[] = [-1, 0, 1, 2]
      .flatMap((h) => reasons.map((reason) => `${reason}_${String(API_HOUR + h)}`))
      .slice(0, 13)
      .map((refId) => ({ kind: 'OWNER_ALERT', alert: 'held', refId }));
    expect(new Set(backlog.map((job) => notifyJobId(job))).size).toBe(13);
    for (const job of backlog) expect(await t.run(jobOf(job), 'fulfillment')).toBe('queued');
    expect(t.handled).toHaveLength(13);
    expect(t.caps.size).toBe(0);
    expect(ROWLESS_WORKER_ALERTS).not.toContain('held');
  });

  it('alerts about a row, customer notices and the api queue are never counted', async () => {
    const t = setup();
    for (let n = 0; n < 10; n += 1) {
      expect(await t.run(jobOf(reviewResolved), 'fulfillment')).toBe('queued');
      expect(await t.run(jobOf(topup), 'bankfeed')).toBe('queued');
      expect(await t.run(jobOf(down(n + 1)), 'api')).toBe('queued');
    }
    expect(t.caps.size).toBe(0);
  });
});
