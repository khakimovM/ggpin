import { createPrismaClient, type PrismaClient } from '@repo/db';
import { becomeApiRole } from '../../../../config/__tests__/api-db-role';
import { buildE2eEnv } from '../../../../config/__tests__/e2e-env';
import { nextTestTelegramId } from '../../../../config/__tests__/test-telegram-id';
import type { Db } from '../../../../infra/prisma/db';
import type { PrismaService } from '../../../../infra/prisma/prisma.service';
import { AdminUsersRepository } from '../../admins/admin-users.repository';
import { AdminLoginOpener } from '../admin-login-open.service';
import { AdminLoginRequestRepository } from '../admin-login-request.repository';
import { AdminSessionRepository } from '../admin-session.repository';
import { AdminSessionService } from '../admin-session.service';
import type { AdminSessionWatch } from '../admin-session-watch';

// The admin login's writes with the PRODUCTION rights of ggpin_api (deploy/postgres/grants.sql).
// The cleanup of dead login rows was refused in production ("permission denied for table
// LoginRequest"): the repository had a DELETE the role did not. Everything is rolled back.

const ROLLBACK = 'rollback-on-purpose';
const HOUR = 3_600_000;
let db: PrismaClient;
let seq = 0;

beforeAll(() => {
  db = createPrismaClient(buildE2eEnv().DATABASE_URL);
});
afterAll(() => db.$disconnect());

/** `tx` as the one client of the repositories: their own transactions join this one. */
function prismaOver(tx: Db): PrismaService {
  const client: object = new Proxy(tx, {
    get: (target, key) =>
      key === '$transaction'
        ? (work: (inner: unknown) => unknown) => work(client)
        : (Reflect.get(target, key) as unknown),
  });
  return { client } as unknown as PrismaService;
}

/** `setup` as the table owner, then `work` as ggpin_api (deferred checks too), then a rollback. */
async function asApi<T>(setup: (tx: Db) => Promise<T>, work: (tx: Db, seeded: T) => Promise<void>) {
  const run = db.$transaction(
    async (tx) => {
      const seeded = await setup(tx);
      await becomeApiRole(tx);
      await work(tx, seeded);
      await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');
      throw new Error(ROLLBACK);
    },
    { timeout: 25_000 },
  );
  await expect(run).rejects.toThrow(ROLLBACK);
}

const newNonce = () => `role-${process.pid}-${Date.now()}-${++seq}`.padEnd(43, 'x');

describe('the admin login under the production rights of ggpin_api', () => {
  it('deleteExpiredBefore deletes dead admin rows only', async () => {
    const now = new Date();
    const before = new Date(now.getTime() - 24 * HOUR);
    const old = new Date(before.getTime() - 1);
    const code = { telegramId: BigInt(nextTestTelegramId()), codeHash: 'a'.repeat(64) };
    const dead = [
      { kind: 'ADMIN', status: 'PENDING', expiresAt: old },
      { kind: 'ADMIN', status: 'CODE_SENT', expiresAt: old, ...code },
      { kind: 'ADMIN', status: 'EXPIRED', expiresAt: old, ...code },
    ];
    const kept = [
      // Live, just expired, and expired exactly at the limit.
      { kind: 'ADMIN', status: 'PENDING', expiresAt: new Date(now.getTime() + HOUR) },
      { kind: 'ADMIN', status: 'CODE_SENT', expiresAt: new Date(now.getTime() + HOUR), ...code },
      { kind: 'ADMIN', status: 'EXPIRED', expiresAt: new Date(now.getTime() - HOUR) },
      { kind: 'ADMIN', status: 'PENDING', expiresAt: before },
      // The record behind a session and behind a "this was not me", however old.
      { kind: 'ADMIN', status: 'USED', expiresAt: old, ...code },
      { kind: 'ADMIN', status: 'USED', expiresAt: old, ...code, sessionFamilyId: 'session-1' },
      { kind: 'ADMIN', status: 'DENIED', expiresAt: old, ...code, sessionFamilyId: 'session-2' },
      { kind: 'ADMIN', status: 'DENIED', expiresAt: old, ...code },
      // The web store's login is not this cleanup's business.
      { kind: 'USER', status: 'PENDING', expiresAt: old },
      { kind: 'USER', status: 'EXPIRED', expiresAt: old },
    ];
    await asApi(
      async (tx) => {
        const add = async (rows: typeof dead) => {
          const data = rows.map((row) => ({ ...row, nonce: newNonce() }));
          await tx.loginRequest.createMany({ data });
          return data.map((row) => row.nonce);
        };
        return { dead: await add(dead), kept: await add(kept) };
      },
      async (tx, seeded) => {
        const deleted = await new AdminLoginRequestRepository(prismaOver(tx)).deleteExpiredBefore(
          before,
        );
        // Other suites may have left dead rows of their own in this database.
        expect(deleted).toBeGreaterThanOrEqual(dead.length);
        const left = await tx.loginRequest.findMany({
          where: { nonce: { in: [...seeded.dead, ...seeded.kept] } },
          select: { nonce: true },
        });
        expect(left.map((row) => row.nonce).sort()).toEqual([...seeded.kept].sort());
      },
    );
  });

  it('every other write of the path is allowed too, from the link to the ended session', async () => {
    const now = new Date();
    const telegramId = BigInt(nextTestTelegramId());
    const codeHash = 'b'.repeat(64);
    await asApi(
      (tx) => tx.adminUser.create({ data: { telegramId, name: 'Role test', role: 'OWNER' } }),
      async (tx, admin) => {
        const prisma = prismaOver(tx);
        const requests = new AdminLoginRequestRepository(prisma);
        const admins = new AdminUsersRepository(prisma);
        const sessions = new AdminSessionRepository(prisma);
        const config = { ADMIN_TELEGRAM_IDS: [telegramId] };
        const service = new AdminSessionService(
          sessions,
          admins,
          {} as unknown as AdminSessionWatch,
          config,
        );
        const link = async () => {
          const nonce = newNonce();
          await requests.create({ nonce, now, expiresAt: new Date(now.getTime() + HOUR) });
          return nonce;
        };
        const claim = async (nonce: string) => {
          const codeExpiresAt = new Date(now.getTime() + 180_000);
          await requests.lockTelegramId(telegramId, tx);
          await admins.lockForLogin(tx, admin.id);
          return requests.claimForCode({ nonce, telegramId, codeHash, codeExpiresAt, now }, tx);
        };

        await link();
        expect((await requests.makeRoomForOpen(now, 1)).expired).toBeGreaterThanOrEqual(1);

        const used = await link();
        expect(await claim(used)).toBe(true);
        expect(await requests.release({ nonce: used, telegramId, codeHash, now })).toBe(true);
        expect(await claim(used)).toBe(true);
        const attempt = await requests.registerAttempt(used, now);
        if (attempt === null) throw new Error('the attempt was not counted');
        const client = { ip: '203.0.113.7', userAgent: 'role-test' };
        const opener = new AdminLoginOpener(requests, admins, service, config);
        const { session } = await opener.open({
          loginRequestId: attempt.id,
          adminId: admin.id,
          ...client,
          now,
        });
        const later = new Date(now.getTime() + 120_000);
        await sessions.touch(session.sessionId, later, later);
        expect(await requests.denyUsed(used, telegramId, tx)).toBe(true);
        expect(await service.endForDeniedLogin(session.sessionId, telegramId, later, tx)).toBe(
          true,
        );

        const denied = await link();
        expect(await claim(denied)).toBe(true);
        expect(await requests.deny(denied, telegramId, now)).not.toBeNull();
        const open = await link();
        expect(await claim(open)).toBe(true);
        expect(await requests.expireOpenOf(telegramId, tx)).toBe(1);
      },
    );
  });
});
