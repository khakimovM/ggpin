import { Logger } from '@nestjs/common';
import { ADAPTER_HEALTH_TTL_MS } from '@repo/shared';
import type { RedisService } from '../../../../infra/redis/redis.service';
import {
  AdapterHealthReader,
  ROUTE_HEALTH_READ_TIMEOUT_MS,
  type RouteHealthLookup,
} from '../adapter-health.reader';
import { toAdminRoute } from '../admin-catalog.mapper';

// The api's side of adapter:health:<code>: read-only, bounded, and UNKNOWN for anything it cannot
// trust (docs/04 route `health`: UNKNOWN when absent).

const NOW = Date.parse('2026-12-18T09:00:00Z');

function reader(answer: (key: string) => Promise<string>) {
  const asked: string[] = [];
  const client = {
    getrange: (key: string, start: number, end: number) => {
      asked.push(`${key} ${String(start)} ${String(end)}`);
      return answer(key);
    },
  };
  const health = new AdapterHealthReader({ client } as unknown as RedisService, {
    now: () => new Date(NOW),
  });
  return { health, asked };
}

const only = (lookup: RouteHealthLookup) =>
  [...lookup.entries()].map(([adapter, h]) => [adapter, h.health, h.checkedAt.toISOString()]);

let warned: string[] = [];
beforeEach(() => {
  warned = [];
  jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation((m: unknown) => void warned.push(String(m)));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('AdapterHealthReader', () => {
  it('reads only adapter:health:BUYPIN, bounded to 64 bytes', async () => {
    const { health, asked } = reader(() => Promise.resolve(`OK|-|live|${String(NOW)}`));
    expect(only(await health.snapshot())).toEqual([['BUYPIN', 'OK', '2026-12-18T09:00:00.000Z']]);
    expect(asked).toEqual(['adapter:health:BUYPIN 0 63']);
  });

  it.each([
    ['DEGRADED|READONLY|readonly', 'DEGRADED'],
    ['DOWN|OFF|off', 'DOWN'],
    ['DOWN|LOW_BALANCE|live', 'DOWN'],
  ])('%s -> %s', async (head, expected) => {
    const { health } = reader(() => Promise.resolve(`${head}|${String(NOW - 1000)}`));
    expect(only(await health.snapshot())).toEqual([
      ['BUYPIN', expected, '2026-12-18T08:59:59.000Z'],
    ]);
  });

  it.each([
    ['no key (no worker, or its TTL ran out)', ''],
    ['a value the worker would not write', 'OK|OFF|live|1766050000000'],
    ['junk', 'hello'],
    ['64 bytes or more', 'x'.repeat(64)],
    ['older than two TTLs', `OK|-|live|${String(NOW - 2 * ADAPTER_HEALTH_TTL_MS - 1)}`],
    ['from the future', `OK|-|live|${String(NOW + ADAPTER_HEALTH_TTL_MS + 1)}`],
  ])('%s: nothing (UNKNOWN)', async (_name, value) => {
    const { health } = reader(() => Promise.resolve(value));
    expect((await health.snapshot()).size).toBe(0);
  });

  it('a Redis error: nothing, a warning with the error name only, no throw', async () => {
    const { health } = reader(() =>
      Promise.reject(new Error('NOPERM redis://api:secret@redis:6379')),
    );
    expect((await health.snapshot()).size).toBe(0);
    expect(warned).toEqual(['adapter health unreadable: Error']);
  });

  it('a failing streak warns once; a good read ends it, the next failure warns again', async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    let fail = true;
    const { health } = reader(() =>
      fail ? Promise.reject(new Error('NOPERM')) : Promise.resolve(''),
    );
    for (let i = 0; i < 3; i += 1) expect((await health.snapshot()).size).toBe(0);
    expect(warned).toEqual(['adapter health unreadable: Error']);
    fail = false;
    await health.snapshot();
    fail = true;
    await health.snapshot();
    expect(warned).toHaveLength(2);
  });

  it('a slow Redis: nothing after the timeout', async () => {
    jest.useFakeTimers();
    const { health } = reader(() => new Promise<string>(() => undefined));
    const pending = health.snapshot();
    jest.advanceTimersByTime(ROUTE_HEALTH_READ_TIMEOUT_MS);
    expect((await pending).size).toBe(0);
  });
});

describe('toAdminRoute', () => {
  const row = { id: 'r1', adapter: 'BUYPIN', priority: 1, isEnabled: true };
  const at = new Date(NOW);

  it('the published health and its time', () => {
    const lookup: RouteHealthLookup = new Map([['BUYPIN', { health: 'DEGRADED', checkedAt: at }]]);
    expect(toAdminRoute(row, lookup)).toEqual({
      ...row,
      health: 'DEGRADED',
      healthCheckedAt: '2026-12-18T09:00:00.000Z',
    });
  });

  it('no lookup, or another adapter only: UNKNOWN with no time', () => {
    const lookup: RouteHealthLookup = new Map([['FRAGMENT', { health: 'OK', checkedAt: at }]]);
    for (const route of [toAdminRoute(row), toAdminRoute(row, lookup)]) {
      expect(route).toMatchObject({ health: 'UNKNOWN', healthCheckedAt: null });
    }
  });
});
