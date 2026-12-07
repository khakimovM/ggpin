import { nextTestTelegramId } from '../../../config/__tests__/test-telegram-id';
import { randomBytes } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { TopupCard } from '@repo/db';
import {
  ACCESS_COOKIE_NAME,
  BANK_FEED_HEARTBEAT_KEY,
  CSRF_HEADER,
  NOTIFY_QUEUE_OF,
  PAY_TOKEN_HEADER,
  notifyJobSchema,
  type QueueProcess,
} from '@repo/shared';
import type { JobType, Queue } from 'bullmq';
import {
  queueJobIds,
  removeJobsAddedSince,
} from '../../../infra/queue/__tests__/queue-jobs-cleanup';
import type { DestinationStream } from 'pino';
import { AppModule } from '../../../app.module';
import { configureApp } from '../../../app.setup';
import { createHttpAdapter } from '../../../common/http/create-http-adapter';
import { buildE2eEnv } from '../../../config/__tests__/e2e-env';
import type { Env } from '../../../config/env';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { RedisService } from '../../../infra/redis/redis.service';
import { TokenCodec } from '../../auth/token-codec';
import { WebSessionService } from '../../auth/web-session.service';
import { UsersService } from '../../users/users.service';
import { PAYMENT_METHODS_CACHE_KEY } from '../payment-methods.service';
import { payViewLimitKey } from '../pay-view.service';
import { topupRateKey } from '../topup-limits';
import { prepareCardPool, retire } from './payments-e2e.cards';
import { TEST_HOLDER, syntheticPan } from './payments.fixtures';
import {
  HOUR,
  HUGE_LIMIT,
  MINUTE,
  createBody,
  newKey,
  type CardOptions,
  type Envelope,
  type FixtureIntent,
  type Reply,
  type TestUser,
  type UserOptions,
} from './payments-e2e.types';

export * from './payments-e2e.types';

export interface PaymentsE2eOptions {
  readonly env?: Readonly<Record<string, string>>;
  readonly logDestination?: DestinationStream;
  /** Providers replaced by fixed values (e.g. the suffix random source). */
  readonly overrides?: readonly { readonly provide: symbol; readonly useValue: unknown }[];
}

// Boots the real app on the *_test database and Redis DB 15 (one app per file). Users, intents
// and audit rows are never deleted (restricted references, append-only audit): every test uses
// its own random users and cards. Before each test the bank-feed heartbeat is fresh and every
// card of earlier tests is retired, so a test sees exactly the cards it made.
export function usePaymentsE2e(options: PaymentsE2eOptions = {}) {
  const env: Env = buildE2eEnv(options.env);
  let app: NestFastifyApplication;
  let ipSeq = 0;
  const userIds: string[] = [];
  const cardIds: string[] = [];
  const liveCards: string[] = [];
  const jobIds = new Set<string>();
  // B5: every notify job a file adds is removed after it, on each of the three notify queues.
  const notifyBefore = new Map<string, Set<string>>();
  const notifyQueueOf = (producer: QueueProcess): Queue =>
    app.get<Queue>(getQueueToken(NOTIFY_QUEUE_OF[producer]));
  const notifyQueues = (): Queue[] =>
    Object.values(NOTIFY_QUEUE_OF).map((name) => app.get<Queue>(getQueueToken(name)));

  const db = (): PrismaService['client'] => app.get(PrismaService).client;
  const redis = (): RedisService['client'] => app.get(RedisService).client;
  const nextIp = (): string => {
    ipSeq += 1;
    return `10.${String(Math.floor(ipSeq / 65536) % 256)}.${String(Math.floor(ipSeq / 256) % 256)}.${String((ipSeq % 255) + 1)}`;
  };
  const heartbeat = async (ageMs = 0): Promise<void> => {
    await redis().set(BANK_FEED_HEARTBEAT_KEY, String(Date.now() - ageMs));
  };

  beforeAll(async () => {
    let builder = Test.createTestingModule({
      imports: [AppModule.register(env, { logDestination: options.logDestination })],
    });
    for (const o of options.overrides ?? []) {
      builder = builder.overrideProvider(o.provide).useValue(o.useValue);
    }
    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(createHttpAdapter(env), {
      bufferLogs: true,
    });
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    for (const q of notifyQueues()) notifyBefore.set(q.name, await queueJobIds(q));
    await prepareCardPool(db());
  });

  beforeEach(async () => {
    await retire(db(), liveCards.splice(0));
    await redis().del(PAYMENT_METHODS_CACHE_KEY); // a cached answer of the previous test
    await heartbeat();
  });

  afterAll(async () => {
    await retire(db(), cardIds);
    const intents = await db().paymentIntent.findMany({
      where: { userId: { in: userIds } },
      select: { id: true },
    });
    const keys = [
      BANK_FEED_HEARTBEAT_KEY,
      PAYMENT_METHODS_CACHE_KEY,
      ...userIds.map(topupRateKey),
      ...intents.map((i) => payViewLimitKey(i.id)),
    ];
    await redis().del(...keys);
    const queue = notifyQueueOf('api');
    for (const id of jobIds) await queue.remove(id).catch(() => 0);
    for (const q of notifyQueues())
      await removeJobsAddedSince(q, notifyBefore.get(q.name) ?? new Set());
    // cardReservedHigh jobs of this file's cards (any request on a small-limit card may raise one).
    const ours = new Set(cardIds);
    for (const job of await queue.getJobs(['waiting', 'delayed', 'completed', 'failed'])) {
      const data = notifyJobSchema.safeParse(job.data);
      const alert = data.success && data.data.kind === 'OWNER_ALERT' ? data.data : null;
      const card = alert?.alert === 'cardReservedHigh' ? alert.refId : '';
      if (ours.has(card.split('_')[0] ?? '')) await job.remove().catch(() => 0);
    }
    await app.close();
  });

  const newUser = async (opts: UserOptions = {}): Promise<TestUser> => {
    const now = new Date();
    const telegramId = nextTestTelegramId();
    const { user } = await app.get(UsersService).ensureTelegramUser(
      {
        telegramId: BigInt(telegramId),
        firstName: opts.firstName ?? 'Payer',
        ...(opts.username === undefined ? {} : { username: opts.username }),
      },
      { now },
    );
    userIds.push(user.id);
    await db().user.update({
      where: { id: user.id },
      data: {
        locale: opts.locale ?? 'uz',
        createdAt: new Date(now.getTime() - (opts.ageDays ?? 0) * 24 * HOUR),
      },
    });
    const iat = Math.floor(now.getTime() / 1000);
    const token = app.get(TokenCodec).sign({ typ: 'tg', sub: user.id, iat, exp: iat + 3600 });
    return { id: user.id, bearer: { authorization: `Bearer ${token}` } };
  };

  /**
   * The same user on a web cookie session instead of the Mini App bearer (newUser's default): a
   * live session family, its access cookie and the CSRF header + our Origin every POST needs.
   * Only a web session gets the card in the intent answers (owner, 2026-12-02).
   */
  const asWeb = async (user: TestUser): Promise<TestUser> => {
    const sessions = app.get(WebSessionService);
    const now = new Date();
    const { familyId } = await sessions.createSession(user.id, { ip: '203.0.113.9' }, now);
    const token = sessions.issueAccessToken(user.id, familyId, now);
    return {
      id: user.id,
      bearer: { cookie: `${ACCESS_COOKIE_NAME}=${token}`, [CSRF_HEADER]: '1', origin: env.WEB_URL },
    };
  };

  /** A receiving card written directly (ACTIVE and verified unless told otherwise). */
  const card = async (opts: CardOptions = {}): Promise<TopupCard> => {
    const status = opts.status ?? 'ACTIVE';
    for (let attempt = 0; ; attempt += 1) {
      const pan = syntheticPan();
      try {
        const row = await db().topupCard.create({
          data: {
            bank: opts.bank ?? 'HUMO',
            pan,
            last4: pan.slice(-4),
            holderName: TEST_HOLDER,
            status,
            receiveLimitTiyin: opts.limitTiyin ?? HUGE_LIMIT,
            monthlyLimitTiyin: opts.monthlyLimitTiyin ?? null,
            verifyAmountTiyin: 100_100n,
            verifiedAt: status === 'VERIFYING' ? null : new Date(),
            retiredAt: status === 'RETIRED' ? new Date() : null,
            autoCreditPaused: opts.autoCreditPaused ?? false,
          },
        });
        cardIds.push(row.id);
        liveCards.push(row.id);
        return row;
      } catch (error) {
        if (attempt === 9) throw error; // a (bank, last4) clash with a live card: new PAN
      }
    }
  };

  /** An intent written directly (history the API did not create in this test). */
  const fixtureIntent = async (userId: string, f: FixtureIntent): Promise<string> => {
    const tag = randomBytes(8).toString('hex');
    const expiresAt = f.expiresAt ?? new Date(f.createdAt.getTime() + 30 * MINUTE);
    const row = await db().paymentIntent.create({
      data: {
        userId,
        provider: 'P2P_CARD',
        cardId: f.cardId,
        baseAmountTiyin: f.baseTiyin,
        amountTiyin: f.baseTiyin + BigInt(f.suffixSom) * 100n,
        status: f.status,
        purpose: 'TOPUP',
        idempotencyKey: `fx_${tag}`,
        requestHash: `fx_${tag}`,
        createdAt: f.createdAt,
        expiresAt,
        reservedUntil: f.reservedUntil,
        paidAt: f.paidAt ?? null,
      },
      select: { id: true },
    });
    return row.id;
  };

  const send = async (
    method: 'GET' | 'POST' | 'OPTIONS',
    path: string,
    headers: Record<string, string>,
    payload?: object,
    remoteAddress: string = nextIp(),
  ): Promise<Reply> => {
    const res = await app.inject({
      method,
      url: `/api/v1${path}`,
      headers,
      remoteAddress,
      ...(payload === undefined ? {} : { payload }),
    });
    const body = res.body === '' ? { success: false } : res.json<Envelope>();
    return { status: res.statusCode, headers: res.headers, body };
  };

  return {
    /** A card the code under test created: retired with the others. */
    adopt: (cardId: string) => {
      cardIds.push(cardId);
      liveCards.push(cardId);
    },
    /** A notify job id to remove from Redis after the file. */
    trackJob: (jobId: string) => {
      jobIds.add(jobId);
    },
    notifyQueue: () => notifyQueueOf('api'),
    /** The notify queue of one producer (P11-S6: worker roles add to their own). */
    notifyQueueOf,
    /** Jobs of all three notify queues in these states. */
    notifyJobs: async (states: JobType[]) =>
      (await Promise.all(notifyQueues().map((q) => q.getJobs(states)))).flat(),
    app: () => app,
    db,
    redis,
    env,
    heartbeat,
    newUser,
    asWeb,
    card,
    fixtureIntent,
    send,
    create: (user: TestUser, body: object = createBody(), key: string = newKey()) =>
      send('POST', '/payments/intents', { ...user.bearer, 'idempotency-key': key }, body),
    get: (path: string, user: TestUser | null) => send('GET', path, user?.bearer ?? {}),
    post: (path: string, user: TestUser, body: object = {}) =>
      send('POST', path, user.bearer, body),
    pay: (intentId: string, token: string | null, ip?: string) =>
      send(
        'GET',
        `/payments/pay/${intentId}`,
        token === null ? {} : { [PAY_TOKEN_HEADER]: token },
        undefined,
        ip,
      ),
  };
}

export type PaymentsE2e = ReturnType<typeof usePaymentsE2e>;
