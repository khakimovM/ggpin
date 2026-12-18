import { Logger } from '@nestjs/common';
import {
  ADAPTER_HEALTH_PUBLISH_EVERY_MS,
  ADAPTER_HEALTH_TTL_MS,
  decodeAdapterHealth,
  type NotifyJob,
} from '@repo/shared';
import { BuypinApiKey, type BuypinConfig } from '../../../config/buypin-env';
import type { RedisService } from '../../../infra/redis/redis.service';
import { BuypinAlerts } from '../../buypin/buypin-alerts';
import { BuypinHealth } from '../../buypin/buypin-health';
import { parseAccount } from '../../buypin/buypin-parsers';
import { NOW, TEST_KEY, meAnswer } from '../../buypin/__tests__/buypin-fakes';
import type { FulfillmentAdapter } from '../../fulfillment-adapter';
import { AdapterHealthPublisher } from '../adapter-health.publisher';

// adapter:health:BUYPIN: a TTL'd status code for the admin panel. Proves the key, the TTL, the
// value (no key, no balance), the boot order and that a Redis failure never throws.

const USD = 1_000_000n;
const BALANCE = 123.456789;

interface Write {
  readonly key: string;
  readonly value: string;
  readonly mode: string;
  readonly ttlMs: number;
}

function fakeRedis(fail = false) {
  const writes: Write[] = [];
  const client = {
    set: (key: string, value: string, mode: string, ttlMs: number) => {
      if (fail) return Promise.reject(new Error('NOPERM connection redis://user:secret@host'));
      writes.push({ key, value, mode, ttlMs });
      return Promise.resolve('OK');
    },
  };
  return { redis: { client } as unknown as RedisService, writes };
}

function setup(options: {
  mode: 'off' | 'readonly' | 'live';
  routed?: boolean;
  dryRun?: boolean;
  failRedis?: boolean;
}) {
  const key = new BuypinApiKey(TEST_KEY);
  const buypin: BuypinConfig | undefined =
    options.mode === 'off'
      ? undefined
      : {
          mode: options.mode,
          key,
          costSurchargeBps: options.mode === 'live' ? 0 : null,
          minBalanceMicroUsdt: options.mode === 'live' ? 10n * USD : null,
        };
  let looks = 0;
  const client =
    buypin === undefined
      ? null
      : {
          account: () => {
            looks += 1;
            return Promise.resolve(parseAccount(meAnswer({ balance: BALANCE })));
          },
        };
  const queue = { add: (_name: string, _data: NotifyJob) => Promise.resolve({}) };
  const health = new BuypinHealth(client, new BuypinAlerts(queue), { BUYPIN: buypin });
  const adapters = new Map<string, FulfillmentAdapter>(
    options.routed === true ? [['BUYPIN', {} as FulfillmentAdapter]] : [],
  );
  const { redis, writes } = fakeRedis(options.failRedis);
  const publisher = new AdapterHealthPublisher(redis, health, adapters, {
    BUYPIN: buypin,
    FULFILLMENT_DRY_RUN: options.dryRun ?? false,
  });
  return { publisher, health, writes, looks: () => looks };
}

let warned: string[] = [];
beforeEach(() => {
  warned = [];
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation((m: unknown) => void warned.push(String(m)));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** Lets every pending promise chain run (setImmediate is not faked). */
const flush = async () => {
  for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

describe('AdapterHealthPublisher', () => {
  it('live, routed, good account: OK under adapter:health:BUYPIN with a three-period TTL', async () => {
    const { publisher, health, writes } = setup({ mode: 'live', routed: true });
    await health.look(NOW);
    await publisher.publish(NOW);
    expect(writes).toEqual([
      {
        key: 'adapter:health:BUYPIN',
        value: `OK|-|live|${String(NOW)}`,
        mode: 'PX',
        ttlMs: ADAPTER_HEALTH_TTL_MS,
      },
    ]);
    expect(ADAPTER_HEALTH_TTL_MS).toBe(3 * ADAPTER_HEALTH_PUBLISH_EVERY_MS);
  });

  it('never writes the key or the balance: a status, a reason code, the mode and a time', async () => {
    const { publisher, health, writes } = setup({ mode: 'live', routed: true });
    await health.look(NOW);
    await publisher.publish(NOW);
    const [write] = writes;
    expect(write).toBeDefined();
    const value = write?.value ?? '';
    expect(value).not.toContain(TEST_KEY);
    expect(value).not.toContain('123');
    expect(value.length).toBeLessThan(64);
    expect(decodeAdapterHealth(value)).toEqual({
      health: 'OK',
      reason: null,
      mode: 'live',
      checkedAtMs: NOW,
    });
  });

  it.each([
    [{ mode: 'off' } as const, `DOWN|OFF|off|${String(NOW)}`],
    [{ mode: 'live', routed: true, dryRun: true } as const, `DOWN|OFF|off|${String(NOW)}`],
    [{ mode: 'readonly' } as const, `DEGRADED|READONLY|readonly|${String(NOW)}`],
    [{ mode: 'live', routed: false } as const, `DOWN|NOT_ROUTED|live|${String(NOW)}`],
  ])('%j publishes %s', async (options, value) => {
    const { publisher, health, writes } = setup(options);
    await health.look(NOW);
    await publisher.publish(NOW);
    expect(writes.map((w) => w.value)).toEqual([value]);
  });

  it('boot: waits for the watch look under way and publishes its answer, then every period', async () => {
    const { publisher, health, writes, looks } = setup({ mode: 'live', routed: true });
    void health.look(NOW);
    publisher.onApplicationBootstrap();
    await flush();
    expect(looks()).toBe(1);
    expect(writes.map((w) => w.value.split('|')[0])).toEqual(['OK']);
    jest.advanceTimersByTime(ADAPTER_HEALTH_PUBLISH_EVERY_MS);
    await flush();
    expect(writes).toHaveLength(2);
    expect(looks()).toBe(1);
    await publisher.onModuleDestroy();
    jest.advanceTimersByTime(5 * ADAPTER_HEALTH_PUBLISH_EVERY_MS);
    await flush();
    expect(writes).toHaveLength(2);
  });

  it('a stopped watch: the published value turns DOWN once the last answer is old', async () => {
    const { publisher, health, writes } = setup({ mode: 'live', routed: true });
    await health.look(NOW);
    await publisher.publish(NOW + 16 * 60_000);
    expect(writes.map((w) => w.value)).toEqual([
      `DOWN|UNREACHABLE|live|${String(NOW + 16 * 60_000)}`,
    ]);
  });

  it('a throwing watch or an unencodable time: publish resolves, nothing is written', async () => {
    const { publisher, health, writes } = setup({ mode: 'live', routed: true });
    await health.look(NOW);
    const status = jest.spyOn(health, 'status').mockImplementationOnce(() => {
      throw new Error('a bug in judging');
    });
    await expect(publisher.publish(NOW)).resolves.toBeUndefined();
    status.mockRestore();
    // NaN: encodeAdapterHealth refuses it (not a safe integer).
    await expect(publisher.publish(Number.NaN)).resolves.toBeUndefined();
    expect(writes).toEqual([]);
    expect(warned).toEqual(['adapter health not published: Error']);
    await publisher.publish(NOW);
    expect(writes).toHaveLength(1);
  });

  it('from the timer: a throwing watch leaves no unhandled rejection', async () => {
    const { publisher, health, writes } = setup({ mode: 'live', routed: true });
    jest.spyOn(health, 'status').mockImplementation(() => {
      throw new Error('a bug in judging');
    });
    const unhandled: unknown[] = [];
    const note = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', note);
    try {
      publisher.onApplicationBootstrap();
      jest.advanceTimersByTime(2 * ADAPTER_HEALTH_PUBLISH_EVERY_MS);
      await flush();
      expect(unhandled).toEqual([]);
      expect(writes).toEqual([]);
    } finally {
      process.off('unhandledRejection', note);
      await publisher.onModuleDestroy();
    }
  });

  it('Redis refuses: no throw, one warning per streak, the error text is not logged', async () => {
    const { publisher, health } = setup({ mode: 'live', routed: true, failRedis: true });
    await health.look(NOW);
    await expect(publisher.publish(NOW)).resolves.toBeUndefined();
    await expect(publisher.publish(NOW + 1)).resolves.toBeUndefined();
    expect(warned).toEqual(['adapter health not published: Error']);
    expect(warned.join(' ')).not.toContain('secret');
  });
});
