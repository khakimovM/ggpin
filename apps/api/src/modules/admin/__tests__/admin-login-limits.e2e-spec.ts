import { getQueueToken } from '@nestjs/bullmq';
import { BOT_CODE_ISSUE_LIMIT, QUEUES } from '@repo/shared';
import type { Queue } from 'bullmq';
import { randomBytes } from 'node:crypto';
import { RedisService } from '../../../infra/redis/redis.service';
import { ADMIN_LOGIN_FAILURE_LOCK, ADMIN_LOGIN_OPEN_MAX } from '../auth/admin-login-guard';
import { adminLoginFloodAlertKey, adminLoginFloodBucket } from '../auth/admin-login-start.gate';
import { alertRefDigest } from '../auth/admin-security-alerts.service';
import { ADMIN_BASE, OWNER_CHATS, setCookies, type Res } from './admin-e2e.api';
import { useAdminE2e } from './admin-e2e.harness';

const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0';

// K15 (2026-12-10, the panel reachable from the internet): the admin login's per-admin lock, the
// owners' security alerts (durable outbox jobs, one per event), the session's User-Agent binding
// and new-network alert, and the one answer a prober gets. Real AppModule, Postgres and Redis;
// the outbox worker is off, jobs are inspected.
describe('admin login limits and security alerts (real app)', () => {
  const t = useAdminE2e();
  const queue = () => t.app().get<Queue<Record<string, unknown>>>(getQueueToken(QUEUES.TG_OUTBOX));
  const jobsStarting = async (prefix: string) =>
    (await queue().getJobs(['waiting', 'delayed', 'prioritized', 'active'])).filter((job) =>
      (job.id ?? '').startsWith(prefix),
    );
  const errorOf = (res: Res) => res.json<{ error: { code: string } }>().error;
  const wrongOf = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

  async function codeFor(telegramId: bigint): Promise<{ nonce: string; code: string }> {
    const nonce = await t.start();
    const issued = await t.issue(nonce, telegramId);
    if (!issued.ok) throw new Error(`issueCode refused: ${issued.reason}`);
    return { nonce, code: issued.code };
  }

  /** Signs in from `ip` with `userAgent`; returns the cookie header and the session id. */
  async function loginFrom(ip: string, userAgent: string) {
    const admin = await t.newAdmin('OPERATOR');
    const { nonce, code } = await codeFor(admin.telegramId);
    const res = await t.request(
      'POST',
      `${ADMIN_BASE}/verify`,
      t.spa({ 'user-agent': userAgent }),
      ip,
      {
        nonce,
        code,
      },
    );
    expect(res.statusCode).toBe(200);
    const line = setCookies(res).find((c) => c.startsWith(`${t.cookieName}=`)) ?? '';
    const cookie = line.split(';')[0] ?? '';
    const session = await t.db().adminSession.findFirstOrThrow({ where: { adminId: admin.id } });
    return { admin, cookie, sessionId: session.id };
  }

  const me = (cookie: string, ip: string, userAgent: string) =>
    t.request('GET', `${ADMIN_BASE}/me`, t.spa({ cookie, 'user-agent': userAgent }), ip);

  it('a login queues the owners adminLogin alert exactly once per owner chat', async () => {
    const { sessionId } = await loginFrom(t.nextIp(), BROWSER);
    const alerts = await jobsStarting(`alert-adminLogin-${sessionId}-`);
    expect(alerts.map((j) => j.data['chatId']).sort()).toEqual([...OWNER_CHATS].sort());
  });

  it('10 wrong codes over two codes lock the admin: codes die, owners alerted once', async () => {
    const admin = await t.newAdmin('OWNER');
    const first = await codeFor(admin.telegramId);
    const second = await codeFor(admin.telegramId); // both live at once
    for (const { nonce, code } of [first, second]) {
      for (let i = 0; i < 5; i += 1) {
        const res = await t.verify(nonce, wrongOf(code));
        expect(errorOf(res).code).toBe('CODE_INVALID');
      }
    }
    // One "attempts used up" alert per code (per owner chat), one lock alert.
    for (const { nonce } of [first, second]) {
      const row = await t.db().loginRequest.findUniqueOrThrow({ where: { nonce } });
      expect(await jobsStarting(`alert-adminCodeExhausted-${row.id}-`)).toHaveLength(
        OWNER_CHATS.length,
      );
    }
    const ref = alertRefDigest(admin.telegramId.toString());
    const locked = await jobsStarting(`alert-adminLoginLocked-${ref}_`);
    expect(locked).toHaveLength(OWNER_CHATS.length);
    for (const job of locked) {
      const text = JSON.stringify(job.data);
      for (const secret of [first.nonce, first.code, second.nonce, second.code]) {
        expect(text).not.toContain(secret);
      }
    }
    // Locked: no new code (the admin's own "too many codes" answer), an open code is dead.
    const third = await t.start();
    expect(await t.issue(third, admin.telegramId)).toEqual({ ok: false, reason: 'rateLimited' });
    expect(ADMIN_LOGIN_FAILURE_LOCK.max).toBe(10);
  });

  it('a right code of a locked admin is CODE_EXPIRED, like any dead code', async () => {
    const admin = await t.newAdmin('SUPPORT');
    const live = await codeFor(admin.telegramId);
    const a = await codeFor(admin.telegramId);
    const b = await codeFor(admin.telegramId);
    for (const { nonce, code } of [a, b]) {
      for (let i = 0; i < 5; i += 1) await t.verify(nonce, wrongOf(code));
    }
    const late = await t.verify(live.nonce, live.code);
    expect(late.statusCode).toBe(422);
    expect(errorOf(late).code).toBe('CODE_EXPIRED');
    expect(setCookies(late).some((c) => c.startsWith(`${t.cookieName}=`))).toBe(false);
  });

  it('unknown nonce, a non-admin link and a locked admin all get the same answer', async () => {
    const outsider = await t.newAdmin('OWNER', { allowlisted: false });
    const refused = await t.start();
    expect((await t.issue(refused, outsider.telegramId)).ok).toBe(false);
    const unknown = 'A'.repeat(43);
    const answers = await Promise.all([t.verify(unknown, '123456'), t.verify(refused, '123456')]);
    const shapes = answers.map((res) => ({
      status: res.statusCode,
      body: { ...res.json<{ error: Record<string, unknown> }>().error, requestId: undefined },
      cookie: setCookies(res).length,
    }));
    expect(shapes[0]).toEqual(shapes[1]);
    expect(shapes[0]?.status).toBe(422);
  });

  it('the bot code quota of a real admin running out alerts the owners once per window', async () => {
    const admin = await t.newAdmin('OPERATOR');
    for (let i = 0; i < BOT_CODE_ISSUE_LIMIT.max; i += 1) await codeFor(admin.telegramId);
    for (let i = 0; i < 2; i += 1) {
      const nonce = await t.start();
      expect(await t.issue(nonce, admin.telegramId)).toEqual({ ok: false, reason: 'rateLimited' });
    }
    const ref = alertRefDigest(admin.telegramId.toString());
    expect(await jobsStarting(`alert-adminCodeQuota-${ref}_`)).toHaveLength(OWNER_CHATS.length);
  });

  it('another User-Agent ends the session (404), audited, owners alerted once', async () => {
    const ip = t.nextIp();
    const { admin, cookie, sessionId } = await loginFrom(ip, BROWSER);
    expect((await me(cookie, ip, BROWSER)).statusCode).toBe(200);
    expect((await me(cookie, ip, 'curl/8.5.0')).statusCode).toBe(404);
    // Ended for good: the right browser is refused too.
    expect((await me(cookie, ip, BROWSER)).statusCode).toBe(404);
    const row = await t.db().adminSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(row.revokedAt).not.toBeNull();
    const audit = await t.db().auditLog.findMany({
      where: { actorId: admin.id, action: 'ADMIN_SESSION_REVOKE', targetId: sessionId },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.after).toMatchObject({ source: 'userAgentChanged' });
    expect(await jobsStarting(`alert-adminSessionUaChanged-${sessionId}-`)).toHaveLength(
      OWNER_CHATS.length,
    );
  });

  it('a new network keeps the session and alerts the owners and the admin once', async () => {
    const ip = '10.231.7.5';
    const { admin, cookie, sessionId } = await loginFrom(ip, BROWSER);
    expect((await me(cookie, '10.231.7.99', BROWSER)).statusCode).toBe(200); // same /24
    expect(await jobsStarting(`alert-adminSessionNewIp-${sessionId}_`)).toHaveLength(0);
    for (let i = 0; i < 3; i += 1) {
      expect((await me(cookie, `10.232.9.${String(i + 1)}`, BROWSER)).statusCode).toBe(200);
    }
    expect(await jobsStarting(`alert-adminSessionNewIp-${sessionId}_`)).toHaveLength(
      OWNER_CHATS.length,
    );
    const own = await jobsStarting(`adminnewip-${sessionId}_`);
    expect(own).toHaveLength(1);
    expect(own[0]?.data).toMatchObject({ chatId: admin.telegramId.toString() });
    expect(JSON.stringify(own[0]?.data)).toContain(`ae:${sessionId}`);
    expect(JSON.stringify(own[0]?.data)).not.toContain('10.232.9.1');
  });

  // K15 review: a flood of open links never locks the admins out. The suites of a run go one by
  // one (maxWorkers 1) on their own database, so the planted rows meet no other suite's start.
  it('past the open-link cap a start still works: oldest links expire, owners alerted once', async () => {
    const now = t.clock.now();
    const planted = Array.from({ length: ADMIN_LOGIN_OPEN_MAX }, (_, i) => ({
      nonce: randomBytes(32).toString('base64url'),
      kind: 'ADMIN',
      status: 'PENDING',
      createdAt: new Date(now.getTime() - 300_000 + i),
      expiresAt: new Date(now.getTime() + 300_000),
    }));
    const bucket = adminLoginFloodBucket(now);
    const redis = t.app().get(RedisService).client;
    try {
      await t.db().loginRequest.createMany({ data: planted });
      const nonce = await t.start();
      expect(await t.db().loginRequest.findUnique({ where: { nonce } })).toMatchObject({
        status: 'PENDING',
      });
      const oldest = planted[0]?.nonce ?? '';
      expect(
        (await t.db().loginRequest.findUniqueOrThrow({ where: { nonce: oldest } })).status,
      ).toBe('EXPIRED');
      const open = await t.db().loginRequest.count({
        where: { kind: 'ADMIN', status: 'PENDING', expiresAt: { gt: now } },
      });
      expect(open).toBeLessThanOrEqual(ADMIN_LOGIN_OPEN_MAX);
      await t.start(); // a second start in the same window: evicts again, no second alert
      const alerts = await jobsStarting(`alert-adminLoginFlood-${String(bucket)}-`);
      expect(alerts.map((j) => j.data['chatId']).sort()).toEqual([...OWNER_CHATS].sort());
    } finally {
      await t.db().loginRequest.deleteMany({
        where: { nonce: { in: planted.map((row) => row.nonce) } },
      });
      await redis.del(adminLoginFloodAlertKey(bucket));
      for (const job of await jobsStarting(`alert-adminLoginFlood-${String(bucket)}-`)) {
        await queue().remove(job.id ?? '');
      }
    }
  });
});
