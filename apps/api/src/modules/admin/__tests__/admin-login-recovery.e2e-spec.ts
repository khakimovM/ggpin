import { getQueueToken } from '@nestjs/bullmq';
import { QUEUES } from '@repo/shared';
import type { Queue } from 'bullmq';
import { randomBytes } from 'node:crypto';
import { RedisService } from '../../../infra/redis/redis.service';
import { ADMIN_LOGIN_FAILURE_LOCK, ADMIN_LOGIN_OPEN_MAX } from '../auth/admin-login-guard';
import { adminLoginFloodAlertKey, adminLoginFloodBucket } from '../auth/admin-login-start.gate';
import { setCookies } from './admin-e2e.api';
import { CLI_ACTOR, cliOf } from './admin-e2e.cli';
import { useAdminE2e } from './admin-e2e.harness';

// K15 delta review: the owner's way out of an admin login lock (admin:login-unlock, SA L-1) and
// a link the bot already claimed (CODE_SENT) surviving the open-link eviction (CR minor).
describe('admin login recovery: unlock CLI and eviction at the cap (real app)', () => {
  const t = useAdminE2e();
  const run = cliOf(t);
  const wrongOf = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  const signedIn = (res: Awaited<ReturnType<typeof t.verify>>) =>
    res.statusCode === 200 && setCookies(res).some((c) => c.startsWith(`${t.cookieName}=`));

  async function codeFor(telegramId: bigint): Promise<{ nonce: string; code: string }> {
    const nonce = await t.start();
    const issued = await t.issue(nonce, telegramId);
    if (!issued.ok) throw new Error(`issueCode refused: ${issued.reason}`);
    return { nonce, code: issued.code };
  }

  it('admin:login-unlock clears a lock with an audit row; the admin signs in again', async () => {
    const admin = await t.newAdmin('OPERATOR');
    const tid = admin.telegramId.toString();
    for (const { nonce, code } of [
      await codeFor(admin.telegramId),
      await codeFor(admin.telegramId),
    ]) {
      for (let i = 0; i < 5; i += 1) await t.verify(nonce, wrongOf(code));
    }
    expect((await t.issue(await t.start(), admin.telegramId)).ok).toBe(false); // locked

    const done = await run(['admin:login-unlock', tid, ...CLI_ACTOR]);
    expect(done.code).toBe(0);
    expect(done.out).toEqual(
      expect.arrayContaining([
        'applied=true',
        `admin=${admin.id}`,
        `failures=${String(ADMIN_LOGIN_FAILURE_LOCK.max)}`,
        'wasLocked=true',
      ]),
    );
    const audits = await t.db().auditLog.findMany({
      where: { targetId: admin.id, action: 'ADMIN_UPDATE', actorType: 'CLI' },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.before).toEqual({ loginFailures: ADMIN_LOGIN_FAILURE_LOCK.max });
    expect(audits[0]?.after).toMatchObject({ loginFailures: 0 });

    const fresh = await codeFor(admin.telegramId);
    expect(signedIn(await t.verify(fresh.nonce, fresh.code))).toBe(true);

    // Nothing left to clear: no change, no second audit row.
    const again = await run(['admin:login-unlock', tid, ...CLI_ACTOR]);
    expect(again.code).toBe(0);
    expect(again.out).toEqual(expect.arrayContaining(['applied=false', 'failures=0']));
    expect(
      await t.db().auditLog.count({ where: { targetId: admin.id, action: 'ADMIN_UPDATE' } }),
    ).toBe(1);
  });

  it('admin:login-unlock of a Telegram id with no admin account changes nothing', async () => {
    const res = await run(['admin:login-unlock', '999000111222', ...CLI_ACTOR]);
    expect(res.code).not.toBe(0);
    expect(res.out).not.toContain('applied=true');
  });

  // The suites of a run go one by one (maxWorkers 1): the planted rows meet no other suite's start.
  it('a claimed link (CODE_SENT) survives the eviction at the cap and its code still signs in', async () => {
    const admin = await t.newAdmin('SUPPORT');
    const claimed = await codeFor(admin.telegramId);
    const now = t.clock.now();
    // Older than every planted row: an eviction that ignored the status would take it first.
    await t.db().loginRequest.update({
      where: { nonce: claimed.nonce },
      data: { createdAt: new Date(now.getTime() - 600_000) },
    });
    const planted = Array.from({ length: ADMIN_LOGIN_OPEN_MAX }, (_, i) => ({
      nonce: randomBytes(32).toString('base64url'),
      kind: 'ADMIN',
      status: 'PENDING',
      createdAt: new Date(now.getTime() - 300_000 + i),
      expiresAt: new Date(now.getTime() + 300_000),
    }));
    const bucket = adminLoginFloodBucket(now);
    const queue = t.app().get<Queue<Record<string, unknown>>>(getQueueToken(QUEUES.TG_OUTBOX));
    try {
      await t.db().loginRequest.createMany({ data: planted });
      await t.start();
      const oldest = planted[0]?.nonce ?? '';
      expect(
        (await t.db().loginRequest.findUniqueOrThrow({ where: { nonce: oldest } })).status,
      ).toBe('EXPIRED');
      expect(
        (await t.db().loginRequest.findUniqueOrThrow({ where: { nonce: claimed.nonce } })).status,
      ).toBe('CODE_SENT');
      expect(signedIn(await t.verify(claimed.nonce, claimed.code))).toBe(true);
    } finally {
      await t.db().loginRequest.deleteMany({
        where: { nonce: { in: planted.map((row) => row.nonce) } },
      });
      await t.app().get(RedisService).client.del(adminLoginFloodAlertKey(bucket));
      const jobs = await queue.getJobs(['waiting', 'delayed', 'prioritized', 'paused']);
      for (const job of jobs) {
        if ((job.id ?? '').startsWith(`alert-adminLoginFlood-${String(bucket)}-`)) {
          await queue.remove(job.id ?? '');
        }
      }
    }
  });
});
