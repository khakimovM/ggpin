import { FRAGMENT_HEALTH_KEY } from '@repo/shared';
import type { RedisService } from '../../../infra/redis/redis.service';
import { FragmentHealth } from '../fragment-health';
import type { FragmentSessionRepository } from '../fragment-session.repository';

// The Fragment health (phase 5 S7): the worker decides by the session rows only (review m2); the
// keep-alive's Redis verdict is the API's view.

const NOW = new Date('2030-03-01T10:00:00Z');
const MAX_OK_AGE = 3_600_000;

function build(
  redisValue: string | null,
  state: 'ACTIVE' | 'DEAD' | 'NONE',
  active: { lastOkAt: Date | null; lastError: string | null } | null = null,
) {
  const client = {
    get: jest.fn(() => Promise.resolve(redisValue)),
    set: jest.fn(() => Promise.resolve('OK')),
    del: jest.fn(() => Promise.resolve(1)),
  };
  const sessions = {
    state: jest.fn(() => Promise.resolve(state)),
    active: jest.fn(() =>
      Promise.resolve(active === null ? null : { status: 'ACTIVE' as const, ...active }),
    ),
  };
  const health = new FragmentHealth(
    { client } as unknown as RedisService,
    sessions as unknown as FragmentSessionRepository,
  );
  return { health, client, sessions };
}

describe('FragmentHealth', () => {
  it.each([
    // A session imported after a death: the dead one's Redis `down` does not hide it (m2).
    ['down', 'ACTIVE', 'ok', 'OK'],
    ['ok', 'ACTIVE', 'ok', 'OK'],
    [null, 'ACTIVE', 'ok', 'OK'],
    ['ok', 'DEAD', 'down', 'DOWN'],
    [null, 'DEAD', 'down', 'DOWN'],
    [null, 'NONE', 'disabled', 'OK'],
    ['down', 'NONE', 'disabled', 'OK'],
    ['garbage', 'NONE', 'disabled', 'OK'],
  ] as const)(
    'Redis %s + rows %s -> %s; simulator %s',
    async (redisValue, state, read, simHealth) => {
      const { health } = build(redisValue, state);
      await expect(health.read()).resolves.toBe(read);
      await expect(health.simulatedAdapterHealth()).resolves.toBe(simHealth);
    },
  );

  // S8 gate (S7 re-review N9): the REAL adapter wants a session the keep-alive has SEEN logged in.
  it.each([
    ['no ACTIVE row', null, 'DOWN', 'NO_SESSION'],
    ['imported, never probed', { lastOkAt: null, lastError: null }, 'DOWN', 'NEVER_CHECKED'],
    [
      'probed OK a minute ago',
      { lastOkAt: new Date(NOW.getTime() - 60_000), lastError: null },
      'OK',
      'READY',
    ],
    [
      'the last look failed',
      { lastOkAt: new Date(NOW.getTime() - 60_000), lastError: 'TIMEOUT' },
      'DOWN',
      'FAILING',
    ],
    [
      'the last OK too old',
      { lastOkAt: new Date(NOW.getTime() - MAX_OK_AGE - 1), lastError: null },
      'DOWN',
      'STALE_CHECK',
    ],
  ] as const)('live adapter: %s -> %s (%s)', async (_, active, expected, readiness) => {
    const { health } = build('ok', active === null ? 'NONE' : 'ACTIVE', active);
    await expect(health.liveAdapterHealth(MAX_OK_AGE, NOW)).resolves.toBe(expected);
    await expect(health.liveReadiness(MAX_OK_AGE, NOW)).resolves.toBe(readiness);
  });

  it('publishes with a TTL, and removes the value for null', async () => {
    const { health, client } = build(null, 'NONE');
    await health.publish('down', 3_600_000);
    expect(client.set).toHaveBeenCalledWith(FRAGMENT_HEALTH_KEY, 'down', 'PX', 3_600_000);
    await health.publish(null, 1);
    expect(client.del).toHaveBeenCalledWith(FRAGMENT_HEALTH_KEY);
  });

  it('a database that cannot be read throws (the router counts that as not healthy)', async () => {
    const { health, sessions } = build(null, 'ACTIVE');
    sessions.state.mockImplementation(() => Promise.reject(new Error('ECONNREFUSED')));
    sessions.active.mockImplementation(() => Promise.reject(new Error('ECONNREFUSED')));
    await expect(health.simulatedAdapterHealth()).rejects.toThrow('ECONNREFUSED');
    await expect(health.liveAdapterHealth(MAX_OK_AGE, NOW)).rejects.toThrow('ECONNREFUSED');
  });

  it('the worker never reads Redis to decide; published() is the API view', async () => {
    const { health, client } = build('down', 'ACTIVE');
    await expect(health.read()).resolves.toBe('ok');
    expect(client.get).not.toHaveBeenCalled();
    await expect(health.published()).resolves.toBe('down');
  });
});
