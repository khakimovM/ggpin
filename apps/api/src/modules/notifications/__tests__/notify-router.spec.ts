import { notifyJobId, type NotifyJob, type NotifySource } from '@repo/shared';
import { Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { NotifyJobRefusedError } from '../notify-router';
import type { WorkerJobVerdict } from '../notify-worker-guard';
import {
  accepted,
  captureErrors,
  jobOf,
  reviewResolved,
  setup,
  topup,
  workerDown,
} from './notify-router.test-fixtures';

// P11-S6 variant E: the api consumes `notify`, `notify-fulfillment` and `notify-bankfeed`. A worker
// role's job is rendered only when its payload parses, that role really queues its kind, its id is
// the id of its data, the api's own queue holds no job with that id, and its rows pass the guard
// (notify-worker-guard.spec.ts). A refusal FAILS the job (CR #2, round 3): unrecoverable, kept in
// the failed set. The api's own jobs are never looked up or checked.

describe('NotifyRouter', () => {
  let errorLines: string[] = [];

  beforeEach(() => {
    errorLines = captureErrors();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const refused = async (run: Promise<unknown>) => {
    const error: unknown = await run.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotifyJobRefusedError);
    expect(error).toBeInstanceOf(UnrecoverableError);
  };

  it.each<[NotifyJob, NotifySource]>([
    [workerDown, 'fulfillment'],
    [workerDown, 'bankfeed'],
    [{ kind: 'OWNER_ALERT', alert: 'queueStuck', refId: 'o1_1' }, 'fulfillment'],
    [{ kind: 'OWNER_ALERT', alert: 'bankfeedDown', refId: '1' }, 'bankfeed'],
    [{ kind: 'OWNER_ALERT', alert: 'walletFrozen', refId: 'u1_l1' }, 'bankfeed'],
    [{ kind: 'OWNER_ALERT', alert: 'cardDraining', refId: 'c1' }, 'bankfeed'],
    [accepted, 'fulfillment'],
    [topup, 'fulfillment'],
    [{ kind: 'ORDER_DELIVERED', refId: 'o1' }, 'bankfeed'],
  ])('refuses %j from %s: logged with kind and queue, nothing rendered', async (data, source) => {
    const t = setup();
    await refused(t.run(jobOf(data), source));
    expect(t.handled).toEqual([]);
    expect(t.lookups).toEqual([]);
    expect(t.checked).toEqual([]);
    expect(errorLines).toHaveLength(1);
    const line = errorLines[0] ?? '';
    expect(line).toContain(source === 'fulfillment' ? 'notify-fulfillment' : 'notify-bankfeed');
    expect(line).toContain(data.kind);
    // Kind and queue only: no refId (no row id) in the line.
    expect(line).not.toContain(data.refId);
  });

  it('a worker copy of an id the api queue holds is dropped (completes); the api job is rendered', async () => {
    const id = notifyJobId(reviewResolved);
    const t = setup({ apiHolds: [id] });
    expect(await t.run(jobOf(reviewResolved), 'fulfillment')).toBe('dropped-api-has-it');
    expect(t.handled).toEqual([]);
    expect(t.checked).toEqual([]);
    expect(await t.run(jobOf(reviewResolved), 'api')).toBe('queued');
    expect(t.handled.map((h) => h.job.id)).toEqual([id]);
    expect(errorLines).toEqual([]);
  });

  it('a worker job the api queue does not hold is checked, then rendered', async () => {
    const t = setup();
    expect(await t.run(jobOf(reviewResolved), 'fulfillment')).toBe('queued');
    expect(t.lookups).toEqual([notifyJobId(reviewResolved)]);
    expect(t.checked).toEqual([reviewResolved]);
    expect(t.handled).toHaveLength(1);
  });

  it('an api job is never looked up nor checked, whatever the worker queues hold', async () => {
    const t = setup({ apiHolds: [notifyJobId(workerDown)], verdict: 'bad-ref' });
    expect(await t.run(jobOf(workerDown), 'api')).toBe('queued');
    expect(await t.run(jobOf(reviewResolved), 'api')).toBe('queued');
    expect(t.lookups).toEqual([]);
    expect(t.checked).toEqual([]);
    expect(t.handled).toHaveLength(2);
  });

  it.each<[WorkerJobVerdict, string]>([
    ['bad-ref', 'has a malformed ref'],
    ['no-subject', 'names a row that does not exist'],
    ['no-audit', 'has no matching audit row'],
    ['bad-notice', 'is about a row of the wrong kind'],
  ])('a guard verdict %s fails the job, logged without ids', async (verdict, text) => {
    const t = setup({ verdict });
    await refused(t.run(jobOf(reviewResolved), 'fulfillment'));
    expect(t.handled).toEqual([]);
    expect(errorLines).toEqual([
      `refused: OWNER_ALERT/reviewResolved on notify-fulfillment ${text}`,
    ]);
  });

  // CR #3 (round 4): a notice that is merely late (an old event, a period gone by) is no refusal:
  // completed with a warning, never an error line or a failed job.
  it.each<[WorkerJobVerdict, string]>([
    ['stale-notice', 'is about an event that is too old by now'],
    ['stale-ref', 'names a period that is not the current one'],
  ])('a guard verdict %s completes the job with a warning', async (verdict, text) => {
    const warned: string[] = [];
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((message: unknown) => {
      warned.push(String(message));
    });
    const t = setup({ verdict });
    expect(await t.run(jobOf(reviewResolved), 'fulfillment')).toBe('dropped-stale');
    expect(t.handled).toEqual([]);
    expect(errorLines).toEqual([]);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('outcome=stale queue=notify-fulfillment');
    expect(warned[0]).toContain(text);
  });

  // Audit M-1: the consumer decides the outbox tier from the source, so it must get the real one.
  it.each<[NotifyJob, NotifySource]>([
    [workerDown, 'api'],
    [reviewResolved, 'fulfillment'],
    [topup, 'bankfeed'],
  ])('hands %j to the consumer with its source (%s)', async (data, source) => {
    const t = setup();
    expect(await t.run(jobOf(data), source)).toBe('queued');
    expect(t.handled.map((h) => h.source)).toEqual([source]);
  });

  it('a retry of a worker job on its own queue goes through again (the check is stateless)', async () => {
    const t = setup();
    const job = { ...jobOf(topup), attemptsMade: 2 };
    expect(await t.run(job, 'bankfeed')).toBe('queued');
    expect(await t.run(job, 'bankfeed')).toBe('queued');
    expect(t.handled).toHaveLength(2);
  });

  it('refuses a worker job whose id is not the id of its data, without a lookup', async () => {
    const t = setup();
    await refused(t.run(jobOf(reviewResolved, 'other-id'), 'fulfillment'));
    expect(t.lookups).toEqual([]);
    expect(t.handled).toEqual([]);
    expect(errorLines).toHaveLength(1);
  });

  // Audit L-4: a malformed worker payload is refused by the router itself, never handed on.
  it.each<NotifySource>(['fulfillment', 'bankfeed'])(
    'refuses a malformed payload from %s itself, logging only the queue',
    async (source) => {
      const t = setup();
      const job = { id: 'secret-looking-id', data: { kind: 'NOPE', refId: 'r1' } };
      await refused(t.run(job, source));
      expect(t.handled).toEqual([]);
      expect(t.lookups).toEqual([]);
      expect(errorLines).toEqual([`refused: invalid payload on notify-${source}`]);
    },
  );

  it('a malformed payload on the api queue still goes to the consumer (which refuses it)', async () => {
    const t = setup();
    await t.run({ id: 'x', data: { kind: 'NOPE' } }, 'api');
    expect(t.handled).toHaveLength(1);
    expect(errorLines).toEqual([]);
  });
});
