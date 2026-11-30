import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { buildE2eEnv } from '../../../config/__tests__/e2e-env';
import type { RedisService } from '../../../infra/redis/redis.service';
import {
  NotifyApiKeysRepository,
  notifyCapKey,
  notifyStaleKey,
} from '../notify-api-keys.repository';

// P11-S6 round 6 (CR #1, SA R5-1): the api's notify marks on a real Redis (DB 15), exactly as the
// router uses them. Both are tied to the job id: a retry of a job that was let through is let
// through again and never takes a second slot; another job is held to the limit. Synthetic keys,
// unique per run, deleted afterwards.
describe('NotifyApiKeysRepository (real Redis)', () => {
  const env = buildE2eEnv();
  const redis = new Redis(env.REDIS_URL);
  const repo = new NotifyApiKeysRepository({ client: redis } as unknown as RedisService);
  const run = randomUUID().slice(0, 8);
  const hour = 500_000 + Math.floor(Math.random() * 1_000);
  const keys: string[] = [];
  const kind = (name: string): string => {
    const k = `${name}${run}`;
    keys.push(notifyCapKey('bankfeed', k, hour), notifyStaleKey('bankfeed', k, hour));
    return k;
  };

  afterAll(async () => {
    await redis.del(...keys);
    await redis.quit();
  });

  it('admitRowlessAlert: the same job again and again holds one slot; the limit holds others', async () => {
    const k = kind('cap');
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(await repo.admitRowlessAlert('bankfeed', k, hour, 'job-a', 3)).toBe(true);
    }
    expect(await redis.scard(notifyCapKey('bankfeed', k, hour))).toBe(1);
    expect(await repo.admitRowlessAlert('bankfeed', k, hour, 'job-b', 3)).toBe(true);
    expect(await repo.admitRowlessAlert('bankfeed', k, hour, 'job-c', 3)).toBe(true);
    expect(await repo.admitRowlessAlert('bankfeed', k, hour, 'job-d', 3)).toBe(false);
    // A job let through earlier still passes in a full hour (its retry).
    expect(await repo.admitRowlessAlert('bankfeed', k, hour, 'job-a', 3)).toBe(true);
    expect(await redis.smembers(notifyCapKey('bankfeed', k, hour))).toEqual(
      expect.arrayContaining(['job-a', 'job-b', 'job-c']),
    );
    expect(await redis.scard(notifyCapKey('bankfeed', k, hour))).toBe(3);
    expect(await redis.ttl(notifyCapKey('bankfeed', k, hour))).toBeGreaterThan(0);
  });

  it('claimStaleAlert: the first job holds the hour, its retry passes, another job does not', async () => {
    const k = kind('stale');
    expect(await repo.claimStaleAlert('bankfeed', k, hour, 'job-a')).toBe(true);
    expect(await repo.claimStaleAlert('bankfeed', k, hour, 'job-a')).toBe(true);
    expect(await repo.claimStaleAlert('bankfeed', k, hour, 'job-b')).toBe(false);
    expect(await redis.get(notifyStaleKey('bankfeed', k, hour))).toBe('job-a');
    expect(await redis.ttl(notifyStaleKey('bankfeed', k, hour))).toBeGreaterThan(0);
  });
});
