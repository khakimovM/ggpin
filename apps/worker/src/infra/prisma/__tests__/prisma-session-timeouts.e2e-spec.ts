import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import {
  DatabaseSessionTimeoutError,
  assertSessionTimeouts,
  createPrismaClient,
  type PrismaClient,
} from '@repo/db';
import { WorkerConfigModule } from '../../../config/config.module';
import { buildE2eEnv } from '../../../config/__tests__/e2e-env';
import { PrismaModule } from '../prisma.module';
import { PrismaService } from '../prisma.service';
import { WORKER_SESSION_TIMEOUTS } from '../worker-session-timeouts';

// 9B-M item 11 (owner 2026-11-29): the worker pins only idle_in_transaction_session_timeout 120 s.
// statement_timeout stays 0: its reconcilers, price sync and TON scans may legitimately run long
// statements, and the API's 20 s must not leak into them through the shared createPrismaClient.

const IDLE_IN_TRANSACTION_TIMEOUT = '25P03';
// The server's FATAL text for 25P03 (src/backend/tcop/postgres.c).
const IDLE_MESSAGE = 'terminating connection due to idle-in-transaction timeout';

/** The server's code on a connection error (pg's DatabaseError carries `code`). */
function sqlStateOfConnectionError(error: Error): unknown {
  return 'code' in error ? error.code : undefined;
}

describe('worker database session limits (9B-M item 11)', () => {
  const env = buildE2eEnv();

  it('the worker PrismaService session shows statement_timeout 0, idle-in-transaction 2min, TimeZone UTC', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerConfigModule.forRoot(env), PrismaModule],
    }).compile();
    await moduleRef.init();
    try {
      const { client } = moduleRef.get(PrismaService);
      const rows = await client.$queryRaw<{ statement: string; idle: string; tz: string }[]>`
        SELECT current_setting('statement_timeout') AS "statement",
               current_setting('idle_in_transaction_session_timeout') AS "idle",
               current_setting('TimeZone') AS "tz"`;
      expect(rows[0]).toEqual({ statement: '0', idle: '2min', tz: 'UTC' });
      // The production boot check agrees with the live session.
      await expect(assertSessionTimeouts(client, WORKER_SESSION_TIMEOUTS)).resolves.toBeUndefined();
    } finally {
      await moduleRef.close();
    }
  });

  it('the constant is the decided value (no statement_timeout)', () => {
    expect(WORKER_SESSION_TIMEOUTS).toEqual({ idleInTransactionSessionTimeoutMs: 120_000 });
  });

  it('the boot check refuses a session whose URL parameter set a statement_timeout', async () => {
    const url = new URL(env.DATABASE_URL);
    url.search = 'statement_timeout=60000';
    const client = createPrismaClient(url.toString(), WORKER_SESSION_TIMEOUTS);
    try {
      await expect(assertSessionTimeouts(client, WORKER_SESSION_TIMEOUTS)).rejects.toBeInstanceOf(
        DatabaseSessionTimeoutError,
      );
    } finally {
      await client.$disconnect();
    }
  });

  describe('what the limit does (a short-limit client of the same factory)', () => {
    let client: PrismaClient;
    afterAll(async () => {
      await client.$disconnect();
    });

    it('a transaction left idle past the limit is ended by the server (25P03), its write is rolled back and the client recovers', async () => {
      const connectionErrors: Error[] = [];
      client = createPrismaClient(
        env.DATABASE_URL,
        { idleInTransactionSessionTimeoutMs: 300 },
        { onConnectionError: (e) => connectionErrors.push(e) },
      );
      const key = `e2e.worker-idle-timeout.${randomUUID()}`;
      let error: unknown = null;
      try {
        await client.$transaction(
          async (tx) => {
            await tx.$executeRaw`
              INSERT INTO "Setting" ("key", "value", "updatedAt") VALUES (${key}, '{}'::jsonb, now())`;
            await new Promise((resolve) => setTimeout(resolve, 1_000));
            await tx.$queryRaw`SELECT 2 AS "two"`;
          },
          { timeout: 10_000 },
        );
      } catch (caught: unknown) {
        error = caught;
      }
      try {
        // Prisma only reports "connection error" on the next query; the server's own FATAL arrives on
        // the connection: SQLSTATE 25P03 with its exact text.
        expect(error).toBeInstanceOf(Error);
        const fatal = connectionErrors.find(
          (e) => sqlStateOfConnectionError(e) === IDLE_IN_TRANSACTION_TIMEOUT,
        );
        expect(fatal?.message).toBe(IDLE_MESSAGE);
        expect(await client.$queryRaw`SELECT 1 AS "one"`).toEqual([{ one: 1 }]);
        const rows = await client.$queryRaw<
          unknown[]
        >`SELECT 1 FROM "Setting" WHERE "key" = ${key}`;
        expect(rows).toEqual([]);
      } finally {
        await client.$executeRaw`DELETE FROM "Setting" WHERE "key" = ${key}`;
      }
    });
  });
});
