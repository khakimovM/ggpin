import { getQueueToken } from '@nestjs/bullmq';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { createHash } from 'node:crypto';
import { QUEUES } from '@repo/shared';
import type { Queue } from 'bullmq';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { RedisService } from '../../../infra/redis/redis.service';
import { newLoginJobId } from '../../auth/new-login-notice.service';
import { maskTelegramId } from '../admins/admin-allowlist';
import { adminLoginFailureKey } from '../auth/admin-login-guard';
import { adminCodeQuotaAlertKey, adminCodeQuotaBucket } from '../auth/admin-login-limits.service';
import { adminLoginStartNetworkKeys } from '../auth/admin-login-start.gate';
import { alertRefDigest } from '../auth/admin-security-alerts.service';
import {
  adminAnonymousLimitKey,
  adminCodeRefusedLogKey,
  adminExportLimitKey,
  adminSessionLimitKey,
  adminWriteLimitKey,
} from '../common/admin-throttle';
import { OWNER_CHATS } from './admin-e2e.api';

/** What one admin e2e suite made, so its afterAll deletes exactly that (split from the harness). */
export interface AdminE2eTracked {
  readonly adminIds: readonly string[];
  readonly telegramIds: readonly bigint[];
  readonly nonces: ReadonlySet<string>;
  readonly ips: ReadonlySet<string>;
  readonly users: readonly bigint[];
}

/** The suite's rows, Redis keys and outbox jobs; runs while the app still lives. */
export async function cleanupAdminE2e(
  app: NestFastifyApplication,
  { adminIds, telegramIds, nonces, ips, users }: AdminE2eTracked,
): Promise<void> {
  const db = app.get(PrismaService).client;
  const sessions = await db.adminSession.findMany({
    where: { adminId: { in: [...adminIds] } },
    select: { id: true },
  });
  const queue = app.get<Queue>(getQueueToken(QUEUES.TG_OUTBOX));
  for (const { id } of sessions) {
    await queue.remove(`adminlogin-${id}`);
    for (const chat of OWNER_CHATS) await queue.remove(`alert-adminLogin-${id}-${chat}`);
  }
  // K15 security alerts of this suite's sessions and admins (ids built from them).
  const ours = [
    ...sessions.flatMap(({ id }) => [
      `alert-adminSessionUaChanged-${id}-`,
      `alert-adminSessionNewIp-${id}_`,
      `adminnewip-${id}_`,
    ]),
    ...telegramIds.flatMap((tid) => {
      const ref = alertRefDigest(tid.toString());
      return [`alert-adminLoginLocked-${ref}_`, `alert-adminCodeQuota-${ref}_`];
    }),
  ];
  const loginRows = await db.loginRequest.findMany({
    where: { nonce: { in: [...nonces] } },
    select: { id: true },
  });
  ours.push(...loginRows.map(({ id }) => `alert-adminCodeExhausted-${id}-`));
  for (const job of await queue.getJobs(['waiting', 'delayed', 'prioritized'])) {
    const jobId = job.id ?? '';
    if (ours.some((prefix) => jobId.startsWith(prefix))) await queue.remove(jobId);
  }
  // The code-quota alert gate of this window and the one before (a suite may span a boundary).
  const buckets = [adminCodeQuotaBucket(new Date()), adminCodeQuotaBucket(new Date()) - 1];
  const keys = [
    ...[...ips].map(adminAnonymousLimitKey),
    ...[...ips].flatMap(adminLoginStartNetworkKeys),
    ...sessions.flatMap(({ id }) => [
      adminSessionLimitKey(id),
      adminWriteLimitKey(id),
      adminExportLimitKey(id),
    ]),
    ...[...nonces].map((n) => `adm:login-origin:${createHash('sha256').update(n).digest('hex')}`),
    ...telegramIds.map((id) => adminCodeRefusedLogKey(maskTelegramId(id))),
    ...telegramIds.map((id) => adminLoginFailureKey(id)),
    ...telegramIds.flatMap((id) => buckets.map((b) => adminCodeQuotaAlertKey(id, b))),
  ];
  if (keys.length > 0) await app.get(RedisService).client.del(...keys);
  const userRows = await db.user.findMany({
    where: { telegramId: { in: [...users, ...telegramIds] } }, // the bot makes users too
    select: { id: true },
  });
  const userIds = userRows.map((u) => u.id);
  await db.loginRequest.deleteMany({
    where: {
      OR: [{ nonce: { in: [...nonces] } }, { telegramId: { in: [...telegramIds, ...users] } }],
    },
  });
  const families = await db.webSession.findMany({
    where: { userId: { in: userIds } },
    distinct: ['familyId'],
    select: { familyId: true },
  });
  for (const { familyId } of families) await queue.remove(newLoginJobId(familyId));
  await db.webSession.deleteMany({ where: { userId: { in: userIds } } });
  await db.wallet.deleteMany({ where: { userId: { in: userIds } } });
  await db.user.deleteMany({ where: { id: { in: userIds } } });
  await db.adminSession.deleteMany({ where: { adminId: { in: [...adminIds] } } });
  await db.adminUser.deleteMany({ where: { id: { in: [...adminIds] } } });
}
