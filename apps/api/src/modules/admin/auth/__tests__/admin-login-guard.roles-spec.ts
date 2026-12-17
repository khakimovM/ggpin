import { randomInt, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { buildRoleRedisEnv } from '../../../../config/__tests__/role-redis-env';
import { FixedWindowCounter } from '../../../../infra/redis/fixed-window-counter';
import { RedisService } from '../../../../infra/redis/redis.service';
import { AdminThrottle } from '../../common/admin-throttle';
import { ADMIN_LOGIN_FAILURE_LOCK, AdminLoginGuard } from '../admin-login-guard';
import { adminCodeQuotaAlertKey } from '../admin-login-limits.service';
import { adminLoginFloodAlertKey } from '../admin-login-start.gate';
import type { AdminSecurityAlertsService } from '../admin-security-alerts.service';
import { AdminSessionWatch, type WatchedSession } from '../admin-session-watch';

// The admin login guards as the production `api` Redis user (real ACL template, real classes). They
// fail OPEN on a Redis error, so a missing key pattern shows nowhere but here: from 2026-12-10 to
// 12-17 the lock was off in production while every unit and e2e test (a Redis without ACL) passed.
// Runs in `npm run test:roles -w worker`, which starts that Redis.
describe('admin login and session guards under the production api Redis ACL', () => {
  const redis = new RedisService(buildRoleRedisEnv('api'));
  const counter = new FixedWindowCounter(redis);
  const guard = new AdminLoginGuard(counter, redis);
  const now = new Date();
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
  });
  afterAll(() => redis.onApplicationShutdown());

  it('is the restricted user: a key outside its patterns is NOPERM (control)', async () => {
    await expect(redis.client.get('adm:unlisted')).rejects.toThrow(/^NOPERM /);
  });

  it('closes the login at the 10th wrong code; clearFailures (GETDEL) opens it again', async () => {
    const admin = BigInt(randomInt(1, 2 ** 40));
    const other = admin + 1n;
    for (let n = 1; n <= ADMIN_LOGIN_FAILURE_LOCK.max; n += 1) {
      expect(await guard.isLocked(admin)).toBe(false);
      const hit = await guard.recordFailure(admin, now);
      expect(hit).toMatchObject({ count: n, justLocked: n === ADMIN_LOGIN_FAILURE_LOCK.max });
    }
    expect(await guard.isLocked(admin)).toBe(true);
    expect(await guard.isLocked(other)).toBe(false);
    expect(await guard.failureCount(admin)).toBe(ADMIN_LOGIN_FAILURE_LOCK.max);

    expect(await guard.clearFailures(admin)).toBe(ADMIN_LOGIN_FAILURE_LOCK.max);
    expect(await guard.isLocked(admin)).toBe(false);
    expect(await guard.clearFailures(admin)).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives the cleanup pass to one caller per window', async () => {
    expect(await guard.cleanupDue()).toBe(true);
    expect(await guard.cleanupDue()).toBe(false);
  });

  it('tells about a new network once per session, not on every request', async () => {
    const alerts = { sessionNewIp: jest.fn(() => Promise.resolve()) };
    const watch = new AdminSessionWatch(redis, alerts as unknown as AdminSecurityAlertsService);
    const session = { id: randomUUID(), ip: '198.51.100.0/24' } as unknown as WatchedSession;
    const client = { ip: '203.0.113.7', userAgent: null };
    await watch.checkAddress(session, client, now);
    await watch.checkAddress(session, client, now);
    expect(alerts.sessionNewIp).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls).toEqual([[expect.stringContaining('ADMIN_SESSION_NEW_IP')]]);
  });

  it('opens the code-quota and flood alert gates once per window', async () => {
    const throttle = new AdminThrottle(counter);
    const bucket = randomInt(1, 2 ** 40);
    for (const key of [adminCodeQuotaAlertKey(1n, bucket), adminLoginFloodAlertKey(bucket)]) {
      expect(await throttle.firstInWindow(key, 60)).toBe(true);
      expect(await throttle.firstInWindow(key, 60)).toBe(false);
    }
  });
});
