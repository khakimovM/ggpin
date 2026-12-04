import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import {
  DatabaseSessionTimeoutError,
  assertSessionTimeouts,
  createPrismaClient,
  type PrismaClient,
} from '@repo/db';
import { ERROR_HTTP_STATUS } from '@repo/shared';
import { resolveError } from '../../../common/http/resolve-error';
import { AppConfigModule } from '../../../config/config.module';
import { buildE2eEnv } from '../../../config/__tests__/e2e-env';
import { API_SESSION_TIMEOUTS } from '../api-session-timeouts';
import { PrismaModule } from '../prisma.module';
import { PrismaService } from '../prisma.service';

// 9-B M-1 (D-70 Q4): every API session carries statement_timeout 20 s and
// idle_in_transaction_session_timeout 30 s, pinned by the server, not by a Node timer. The worker's
// sessions pin only the idle limit, 120 s (apps/worker prisma-session-timeouts.e2e-spec.ts).

const QUERY_CANCELED = '57014';
const IDLE_IN_TRANSACTION_TIMEOUT = '25P03';
// The server's FATAL text for 25P03 (src/backend/tcop/postgres.c).
const IDLE_MESSAGE = 'terminating connection due to idle-in-transaction timeout';

interface Setting {
  value: string;
}

async function show(
  client: PrismaClient,
  name: 'statement_timeout' | 'idle_in_transaction_session_timeout' | 'TimeZone',
) {
  const rows = await client.$queryRaw<Setting[]>`SELECT current_setting(${name}) AS "value"`;
  return rows[0]?.value;
}

function errorField(error: unknown, ...path: string[]): unknown {
  let value: unknown = error;
  for (const key of path) {
    if (typeof value !== 'object' || value === null || !(key in value)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** The SQLSTATE the driver adapter reports for a failed raw query (P2010 → cause.originalCode). */
function sqlStateOf(error: unknown): unknown {
  return (
    errorField(error, 'meta', 'driverAdapterError', 'cause', 'originalCode') ??
    errorField(error, 'cause', 'originalCode') ??
    errorField(error, 'meta', 'code')
  );
}

/** The server's code on a connection error (pg's DatabaseError carries `code`). */
function sqlStateOfConnectionError(error: Error): unknown {
  return 'code' in error ? error.code : undefined;
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('expected the query to fail');
}

describe('API database session limits (9-B M-1)', () => {
  const env = buildE2eEnv();

  it('the API PrismaService session shows statement_timeout 20s, idle-in-transaction 30s, TimeZone UTC', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule.forRoot(env), PrismaModule],
    }).compile();
    await moduleRef.init();
    try {
      const { client } = moduleRef.get(PrismaService);
      expect(await show(client, 'statement_timeout')).toBe('20s');
      expect(await show(client, 'idle_in_transaction_session_timeout')).toBe('30s');
      expect(await show(client, 'TimeZone')).toBe('UTC');
      // Inside an interactive transaction too (a pooled session, not a one-off).
      await client.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<
          Setting[]
        >`SELECT current_setting('statement_timeout') AS "value"`;
        expect(rows[0]?.value).toBe('20s');
      });
    } finally {
      await moduleRef.close();
    }
  });

  it('the constants are the decided values (D-70 Q4)', () => {
    expect(API_SESSION_TIMEOUTS).toEqual({
      statementTimeoutMs: 20_000,
      idleInTransactionSessionTimeoutMs: 30_000,
    });
  });

  describe('what the limits do (a short-limit client of the same factory)', () => {
    const clients: PrismaClient[] = [];
    afterAll(async () => {
      await Promise.all(clients.map((client) => client.$disconnect()));
    });

    it('a statement past statement_timeout is cancelled by the server (57014) and answers a 5xx INTERNAL_ERROR', async () => {
      const client = createPrismaClient(env.DATABASE_URL, { statementTimeoutMs: 300 });
      clients.push(client);
      const started = Date.now();
      const error = await captureError(client.$executeRaw`SELECT pg_sleep(1)`);
      // Cancelled by PostgreSQL well before the 1 s sleep ends: the server enforced it.
      expect(Date.now() - started).toBeLessThan(1_000);
      expect(sqlStateOf(error)).toBe(QUERY_CANCELED);
      // No contract code for it: the filter answers INTERNAL_ERROR (500) and logs the cause.
      const resolved = resolveError(error);
      expect(resolved).toEqual({ code: 'INTERNAL_ERROR', log: true });
      expect(ERROR_HTTP_STATUS[resolved.code]).toBeGreaterThanOrEqual(500);
      // The session is still usable afterwards (only the statement was cancelled).
      expect(await show(client, 'statement_timeout')).toBe('300ms');
    });

    it('a transaction left idle past idle_in_transaction_session_timeout is ended by the server (25P03), its write is rolled back and the client recovers', async () => {
      const connectionErrors: Error[] = [];
      const client = createPrismaClient(
        env.DATABASE_URL,
        { idleInTransactionSessionTimeoutMs: 300 },
        { onConnectionError: (e) => connectionErrors.push(e) },
      );
      clients.push(client);
      const key = `e2e.idle-timeout.${randomUUID()}`;
      try {
        const error = await captureError(
          client.$transaction(
            async (tx) => {
              await tx.$executeRaw`
                INSERT INTO "Setting" ("key", "value", "updatedAt") VALUES (${key}, '{}'::jsonb, now())`;
              await new Promise((resolve) => setTimeout(resolve, 1_000));
              await tx.$queryRaw`SELECT 2 AS "two"`;
            },
            { timeout: 10_000 },
          ),
        );
        // Prisma only reports "connection error" on the next query; the server's own FATAL arrives on
        // the connection: SQLSTATE 25P03 with its exact text.
        expect(error).toBeInstanceOf(Error);
        const fatal = connectionErrors.find(
          (e) => sqlStateOfConnectionError(e) === IDLE_IN_TRANSACTION_TIMEOUT,
        );
        expect(fatal?.message).toBe(IDLE_MESSAGE);
        // The same client answers again: the pool dropped the killed session and opened a new one.
        expect(await client.$queryRaw`SELECT 1 AS "one"`).toEqual([{ one: 1 }]);
        // The row written before the idle wait was never committed.
        const rows = await client.$queryRaw<
          unknown[]
        >`SELECT 1 FROM "Setting" WHERE "key" = ${key}`;
        expect(rows).toEqual([]);
      } finally {
        await client.$executeRaw`DELETE FROM "Setting" WHERE "key" = ${key}`;
      }
    });
  });

  describe('the boot check reads the live values (9B-M SA F1)', () => {
    it('passes on an API session', async () => {
      const client = createPrismaClient(env.DATABASE_URL, API_SESSION_TIMEOUTS);
      try {
        await expect(assertSessionTimeouts(client, API_SESSION_TIMEOUTS)).resolves.toBeUndefined();
      } finally {
        await client.$disconnect();
      }
    });

    it.each(['options=-c%20statement_timeout%3D0', 'idle_in_transaction_session_timeout=0'])(
      'refuses a session whose URL parameter (%s) overrode the pins',
      async (query) => {
        const url = new URL(env.DATABASE_URL);
        url.search = query;
        const client = createPrismaClient(url.toString(), API_SESSION_TIMEOUTS);
        try {
          await expect(assertSessionTimeouts(client, API_SESSION_TIMEOUTS)).rejects.toBeInstanceOf(
            DatabaseSessionTimeoutError,
          );
        } finally {
          await client.$disconnect();
        }
      },
    );
  });
});
