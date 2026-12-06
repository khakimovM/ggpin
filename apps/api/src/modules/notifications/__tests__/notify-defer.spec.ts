import { DelayedError, UnrecoverableError } from 'bullmq';
import { ZodError } from 'zod';
import { runDeferringInfraErrors, type NotifyDeferTiming } from '../notify-defer';
import { isInfraError } from '../notify-infra-error';
import { NotifyJobRefusedError } from '../notify-router';
import { OwnerChatMissingError } from '../notify.consumer';

// P11-S6 CR #1 (rounds 4 and 5): only an infrastructure error of a worker-queue job is waited out
// (moveToDelayed + DelayedError: no attempt spent), and only for 48 h from the api's own first-seen
// mark, never from the producer's job.timestamp. The e2e (notify-worker.e2e-spec.ts (7)) proves it
// on a real queue.
const TIMING: NotifyDeferTiming = { minMs: 15_000, spreadMs: 15_000, maxAgeMs: 48 * 3_600_000 };

const withName = (name: string, message: string, extra: Record<string, unknown> = {}): Error =>
  Object.assign(new Error(message), { name }, extra);
const sysError = (code: string): Error =>
  Object.assign(new Error(`connect ${code}`), { code, syscall: 'connect', errno: -1 });
const adapterError = (cause: Record<string, unknown>): Error =>
  withName('DriverAdapterError', 'adapter', { cause });

/** The api first saw the job fail `firstAgoMs` ago (null: no readable mark). */
function setup(firstAgoMs: number | null = 0) {
  const moveToDelayed = jest.fn((_ts: number, _token?: string) => Promise.resolve());
  const firstDeferredAt = jest.fn((_id: string, nowMs: number) =>
    Promise.resolve(firstAgoMs === null ? null : nowMs - firstAgoMs),
  );
  const onDefer = jest.fn();
  const context = { timing: TIMING, firstDeferredAt, onDefer, random: () => 0 };
  return { job: { id: 'j1', moveToDelayed }, moveToDelayed, firstDeferredAt, onDefer, context };
}

const failWith = (error: Error) => () => Promise.reject(error);

const INFRA: readonly (readonly [string, Error])[] = [
  ['Prisma init', withName('PrismaClientInitializationError', "Can't reach database server")],
  ...['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2037'].map(
    (code) =>
      [`Prisma ${code}`, withName('PrismaClientKnownRequestError', 'db', { code })] as const,
  ),
  [
    'Prisma P2010 over a closed connection',
    withName('PrismaClientKnownRequestError', 'raw', {
      code: 'P2010',
      meta: { driverAdapterError: adapterError({ kind: 'ConnectionClosed' }) },
    }),
  ],
  ['adapter: not reachable', adapterError({ kind: 'DatabaseNotReachable' })],
  ['adapter: postgres 57P01', adapterError({ kind: 'postgres', code: '57P01' })],
  ['adapter: postgres 08006', adapterError({ kind: 'postgres', code: '08006' })],
  ['ECONNREFUSED', sysError('ECONNREFUSED')],
  ['ECONNRESET', sysError('ECONNRESET')],
  ['ETIMEDOUT', sysError('ETIMEDOUT')],
  ['ioredis closed', new Error('Connection is closed.')],
  ['ioredis retries', withName('MaxRetriesPerRequestError', 'Reached the max retries')],
  ['pg terminated', new Error('Connection terminated unexpectedly')],
  ['wrapped cause', Object.assign(new Error('render failed'), { cause: sysError('ECONNRESET') })],
];

const DETERMINISTIC: readonly (readonly [string, Error])[] = [
  ['TranslationError', withName('TranslationError', 'missing key alerts.x')],
  ['ZodError', new ZodError([])],
  ['TypeError', new TypeError("Cannot read properties of undefined (reading 'id')")],
  ['plain Error', new Error('connection terminated by the render')],
  ['Prisma P2002', withName('PrismaClientKnownRequestError', 'unique', { code: 'P2002' })],
  ['Prisma P2025', withName('PrismaClientKnownRequestError', 'not found', { code: 'P2025' })],
  ['adapter: postgres 23505', adapterError({ kind: 'postgres', code: '23505' })],
  ['a refusal', new NotifyJobRefusedError()],
  ['an unrecoverable error', new UnrecoverableError('no row')],
  ['a delay of its own', new DelayedError()],
  ['a missing owner chat', new OwnerChatMissingError()],
];

describe('isInfraError', () => {
  it.each(INFRA)('%s is infrastructure', (_name, error) => {
    expect(isInfraError(error)).toBe(true);
  });
  it.each(DETERMINISTIC)('%s is not', (_name, error) => {
    expect(isInfraError(error)).toBe(false);
  });
  it('a cause chain is followed only so deep', () => {
    let error: unknown = sysError('ECONNRESET');
    for (let i = 0; i < 10; i += 1) error = { message: 'wrap', cause: error };
    expect(isInfraError(error)).toBe(false);
  });
});

describe('runDeferringInfraErrors', () => {
  it('passes a result through untouched', async () => {
    const t = setup();
    expect(await runDeferringInfraErrors(t.job, 'tok', () => Promise.resolve(7), t.context)).toBe(
      7,
    );
    expect(t.moveToDelayed).not.toHaveBeenCalled();
    expect(t.firstDeferredAt).not.toHaveBeenCalled();
  });

  it.each(INFRA)('%s: back to delayed in 15-30 s, no attempt spent', async (_name, error) => {
    const t = setup(60_000);
    const before = Date.now();
    await expect(
      runDeferringInfraErrors(t.job, 'tok', failWith(error), t.context),
    ).rejects.toBeInstanceOf(DelayedError);
    const [until, token] = t.moveToDelayed.mock.calls[0] ?? [0, ''];
    // The defer's own "now" (the one firstDeferredAt gets) is the base: exact, so a loaded runner
    // cannot break a wall-clock bound (CI 2026-11-30: 105 ms passed between `before` and that now).
    const [, now] = t.firstDeferredAt.mock.calls[0] ?? ['', 0];
    expect(token).toBe('tok');
    expect(now).toBeGreaterThanOrEqual(before);
    expect(until - now).toBe(15_000);
    expect(t.onDefer).toHaveBeenCalledWith(15_000);
    expect(t.firstDeferredAt).toHaveBeenCalledWith('j1', expect.any(Number));
  });

  it('the random share spreads the wait up to 30 s', async () => {
    const t = setup();
    const context = { ...t.context, random: () => 0.999 };
    await expect(
      runDeferringInfraErrors(t.job, 'tok', failWith(sysError('ECONNRESET')), context),
    ).rejects.toBeInstanceOf(DelayedError);
    expect(t.onDefer).toHaveBeenCalledWith(29_985);
  });

  it.each(DETERMINISTIC)('%s is not waited out', async (_name, error) => {
    const t = setup();
    await expect(runDeferringInfraErrors(t.job, 'tok', failWith(error), t.context)).rejects.toBe(
      error,
    );
    expect(t.moveToDelayed).not.toHaveBeenCalled();
  });

  it('48 h after the api first saw it fail: the ordinary attempts again', async () => {
    const error = sysError('ECONNREFUSED');
    const young = setup(TIMING.maxAgeMs - 60_000);
    await expect(
      runDeferringInfraErrors(young.job, 'tok', failWith(error), young.context),
    ).rejects.toBeInstanceOf(DelayedError);
    const old = setup(TIMING.maxAgeMs + 1);
    await expect(
      runDeferringInfraErrors(old.job, 'tok', failWith(error), old.context),
    ).rejects.toBe(error);
    expect(old.moveToDelayed).not.toHaveBeenCalled();
  });

  // SA L-1: the age never comes from the producer. A job stamped in the future or with NaN is
  // measured by the api's mark like any other (its timestamp is not even read).
  it.each([
    ['in the future', Date.now() + 365 * 24 * 3_600_000],
    ['NaN', Number.NaN],
  ])('a producer timestamp %s buys nothing: the api mark decides', async (_name, timestamp) => {
    const error = sysError('ECONNRESET');
    const old = setup(TIMING.maxAgeMs + 1);
    const job = { ...old.job, timestamp };
    await expect(runDeferringInfraErrors(job, 'tok', failWith(error), old.context)).rejects.toBe(
      error,
    );
    expect(old.moveToDelayed).not.toHaveBeenCalled();
  });

  it('an unreadable mark or a failing mark store: the error stands', async () => {
    const error = sysError('ECONNRESET');
    const unreadable = setup(null);
    await expect(
      runDeferringInfraErrors(unreadable.job, 'tok', failWith(error), unreadable.context),
    ).rejects.toBe(error);
    const down = setup();
    const context = {
      ...down.context,
      firstDeferredAt: () => Promise.reject(sysError('ECONNREFUSED')),
    };
    await expect(runDeferringInfraErrors(down.job, 'tok', failWith(error), context)).rejects.toBe(
      error,
    );
    expect(unreadable.moveToDelayed).not.toHaveBeenCalled();
    expect(down.moveToDelayed).not.toHaveBeenCalled();
  });

  it('without a lock token or a job id nothing can be moved: the error stands', async () => {
    const error = sysError('ECONNRESET');
    const t = setup();
    await expect(
      runDeferringInfraErrors(t.job, undefined, failWith(error), t.context),
    ).rejects.toBe(error);
    const noId = { id: undefined, moveToDelayed: t.moveToDelayed };
    await expect(runDeferringInfraErrors(noId, 'tok', failWith(error), t.context)).rejects.toBe(
      error,
    );
    expect(t.moveToDelayed).not.toHaveBeenCalled();
  });
});
