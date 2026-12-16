import { FULFILL_ORDER_LOCK_DURATION_MS } from '@repo/shared';
import { DelayedError, UnrecoverableError } from 'bullmq';
import type { FulfillEnqueuer } from '../fulfill-enqueuer';
import type { FulfillOrderService } from '../fulfill-order.service';
import { LANE_BUSY_WAIT_MS, type FulfillLane } from '../fulfill-lanes';
import { FulfillOrderProcessor, isFailedForGood } from '../fulfill-order.processor';

const ORDER = 'cm9orderid000000000000001';

function setup() {
  const run = jest.fn<
    ReturnType<FulfillOrderService['run']>,
    Parameters<FulfillOrderService['run']>
  >();
  const statusOf = jest.fn<
    ReturnType<FulfillOrderService['statusOf']>,
    Parameters<FulfillOrderService['statusOf']>
  >();
  const settleAbandoned = jest.fn<
    ReturnType<FulfillOrderService['settleAbandoned']>,
    Parameters<FulfillOrderService['settleAbandoned']>
  >();
  const enqueue = jest.fn<
    ReturnType<FulfillEnqueuer['enqueue']>,
    Parameters<FulfillEnqueuer['enqueue']>
  >();
  const laneOf = jest.fn((orderId: string) =>
    Promise.resolve<FulfillLane>(orderId.startsWith('game') ? 'SUPPLIER' : 'PAYOUT'),
  );
  const service = { run, statusOf, settleAbandoned, laneOf };
  const enqueuer = { enqueue } as Pick<FulfillEnqueuer, 'enqueue'>;
  const processor = new FulfillOrderProcessor(
    service as unknown as FulfillOrderService,
    enqueuer as FulfillEnqueuer,
  );
  processor['logger'].log = jest.fn();
  processor['logger'].warn = jest.fn();
  processor['logger'].error = jest.fn();
  return { processor, run, statusOf, settleAbandoned, enqueue, laneOf };
}

const job = (
  attemptsMade: number,
  data: unknown = { orderId: ORDER },
  finishedOn?: number | null,
) => ({
  id: ORDER,
  data,
  attemptsMade,
  opts: { attempts: 5 },
  ...(finishedOn === undefined ? {} : { finishedOn }),
});

describe('FulfillOrderProcessor', () => {
  it('runs with the shared lockDuration and two slots, one per lane (fulfill-lanes.ts)', () => {
    const options: unknown = Reflect.getMetadata('bullmq:worker_metadata', FulfillOrderProcessor);
    expect(options).toEqual({ concurrency: 2, lockDuration: FULFILL_ORDER_LOCK_DURATION_MS });
    expect(FULFILL_ORDER_LOCK_DURATION_MS).toBe(240_000);
  });

  it('refuses a payload that is not exactly { orderId } (no retries)', async () => {
    const { processor, run } = setup();
    await expect(processor.process(job(0, { orderId: ORDER, extra: 1 }))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    await expect(processor.process(job(0, { orderId: 'bad id' }))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('tells the service whether this is the last attempt; errors go back to BullMQ', async () => {
    const { processor, run } = setup();
    run.mockResolvedValueOnce('DONE');
    await expect(processor.process(job(3))).resolves.toBe('DONE');
    expect(run).toHaveBeenLastCalledWith(ORDER, { finalAttempt: false });
    run.mockRejectedValueOnce(new Error('pre-send failure'));
    await expect(processor.process(job(4))).rejects.toThrow('pre-send failure');
    expect(run).toHaveBeenLastCalledWith(ORDER, { finalAttempt: true });
  });

  describe('two lanes (audit Y-3)', () => {
    /** Runs end only when they are told to. */
    function gated(t: ReturnType<typeof setup>) {
      const started: string[] = [];
      const ends = new Map<string, () => void>();
      t.run.mockImplementation((orderId) => {
        started.push(orderId);
        return new Promise((resolve) => ends.set(orderId, () => resolve('DONE')));
      });
      const start = (orderId: string, moveToDelayed = jest.fn(() => Promise.resolve())) => ({
        done: t.processor.process({ ...job(0, { orderId }), moveToDelayed }, 't'),
        moveToDelayed,
      });
      return { started, start, end: (orderId: string) => ends.get(orderId)?.() };
    }
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    it('a game order that takes its time never holds up Stars and Premium', async () => {
      const t = gated(setup());
      const game = t.start('game1');
      const stars = t.start('stars1');
      await settle();
      expect(t.started).toEqual(['game1', 'stars1']);
      t.end('stars1');
      await expect(stars.done).resolves.toBe('DONE');
      t.end('game1');
      await expect(game.done).resolves.toBe('DONE');
    });

    it('a second game order gives its slot back at once', async () => {
      const t = gated(setup());
      const first = t.start('game1');
      await settle();
      const second = t.start('game2');
      const before = Date.now();
      await expect(second.done).rejects.toBeInstanceOf(DelayedError);
      expect(second.moveToDelayed).toHaveBeenCalledTimes(1);
      const [at] = (second.moveToDelayed.mock.calls as unknown as [number][])[0] ?? [0];
      expect(at).toBeGreaterThanOrEqual(before + LANE_BUSY_WAIT_MS);
      expect(t.started).toEqual(['game1']);
      t.end('game1');
      await first.done;
      // The lane is free again, also after a run that threw.
      const third = t.start('game2');
      await settle();
      expect(t.started).toEqual(['game1', 'game2']);
      t.end('game2');
      await third.done;
    });

    it('payouts of the hot wallet stay strictly one at a time, in order, also after a throw', async () => {
      const made = setup();
      const t = gated(made);
      const runs = ['stars1', 'stars2', 'stars3'].map((id) => t.start(id));
      await settle();
      expect(t.started).toEqual(['stars1']);
      t.end('stars1');
      await settle();
      expect(t.started).toEqual(['stars1', 'stars2']);
      t.end('stars2');
      await settle();
      t.end('stars3');
      await Promise.all(runs.map(({ done }) => done));
      expect(t.started).toEqual(['stars1', 'stars2', 'stars3']);

      made.run.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce('DONE');
      const [bad, good] = [t.start('stars4'), t.start('stars5')];
      await expect(bad.done).rejects.toThrow('boom');
      await expect(good.done).resolves.toBe('DONE');
    });

    it('a lane that cannot be read: the order runs as it always did', async () => {
      const t = setup();
      t.laneOf.mockRejectedValueOnce(new Error('db down'));
      t.run.mockResolvedValueOnce('DONE');
      await expect(t.processor.process(job(0))).resolves.toBe('DONE');
    });
  });

  it('D-108: an order still with the supplier: the same job is delayed, not finished or failed', async () => {
    const { processor, run, enqueue } = setup();
    run.mockResolvedValueOnce({ waitMs: 15_000 });
    const moveToDelayed = jest.fn((_at: number, _token?: string) => Promise.resolve());
    const before = Date.now();
    await expect(
      processor.process({ ...job(0), moveToDelayed }, 'lock-token'),
    ).rejects.toBeInstanceOf(DelayedError);
    expect(moveToDelayed).toHaveBeenCalledTimes(1);
    const [at, token] = moveToDelayed.mock.calls[0] ?? [];
    expect(token).toBe('lock-token');
    expect(at).toBeGreaterThanOrEqual(before + 15_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 15_000);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('D-108: a job that could not be delayed fails as usual (BullMQ retries it)', async () => {
    const { processor, run } = setup();
    run.mockResolvedValue({ waitMs: 15_000 });
    const moveToDelayed = () => Promise.reject(new Error('redis down'));
    await expect(processor.process({ ...job(0), moveToDelayed }, 't')).rejects.toThrow(
      'redis down',
    );
  });

  it('end of run: re-enqueues an order that is still QUEUED, nothing else, never throws', async () => {
    const { processor, statusOf, enqueue } = setup();
    statusOf.mockResolvedValueOnce('QUEUED');
    enqueue.mockResolvedValueOnce('replace');
    await processor.onCompleted(job(0));
    expect(enqueue).toHaveBeenCalledWith(ORDER);

    statusOf.mockResolvedValueOnce('HELD');
    await processor.onFailed(job(3));
    expect(enqueue).toHaveBeenCalledTimes(1);

    statusOf.mockRejectedValueOnce(new Error('db down'));
    await expect(processor.onCompleted(job(0))).resolves.toBeUndefined();
    await expect(processor.onFailed(undefined)).resolves.toBeUndefined();
  });

  it('S9d F1: a run that ended BUSY is never queued again (the lease holder decides)', async () => {
    const { processor, statusOf, enqueue } = setup();
    statusOf.mockResolvedValue('QUEUED');
    enqueue.mockResolvedValue('replace');
    await processor.onCompleted({ ...job(4), returnvalue: 'BUSY' });
    expect(enqueue).not.toHaveBeenCalled();
    // Every other outcome of a still-QUEUED order: queued again, as before.
    for (const returnvalue of ['DONE', 'NOOP', 'REPLAYED', 'MISSING', undefined]) {
      await processor.onCompleted({ ...job(0), returnvalue });
    }
    expect(enqueue).toHaveBeenCalledTimes(5);
  });

  it('a job failed for good (last attempt, or stalled: finishedOn) is settled, not left silent', async () => {
    const { processor, settleAbandoned, statusOf } = setup();
    settleAbandoned.mockResolvedValue('REVIEW');
    // BullMQ counted the last attempt: attemptsMade = attempts.
    await processor.onFailed(job(5));
    // Stalled more than maxStalledCount: failed without process(), attemptsMade unchanged.
    await processor.onFailed(job(1, { orderId: ORDER }, Date.now()));
    expect(settleAbandoned.mock.calls).toEqual([[ORDER], [ORDER]]);
    expect(statusOf).not.toHaveBeenCalled();
    // A retry follows: only the end-of-run re-check.
    statusOf.mockResolvedValueOnce('PROCESSING');
    await processor.onFailed(job(2));
    expect(settleAbandoned).toHaveBeenCalledTimes(2);
    // An invalid payload has no order to settle.
    await processor.onFailed(job(5, { orderId: 'bad id' }));
    expect(settleAbandoned).toHaveBeenCalledTimes(2);
  });

  it('isFailedForGood: finishedOn, or the attempt count reached', () => {
    expect(isFailedForGood(job(4))).toBe(false);
    expect(isFailedForGood(job(5))).toBe(true);
    expect(isFailedForGood(job(0, {}, 1))).toBe(true);
    // Job.retry() leaves finishedOn = null: a retried job is not failed for good.
    expect(isFailedForGood(job(4, {}, null))).toBe(false);
  });
});
