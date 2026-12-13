import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { QUEUE_JOB_DEFAULTS, QUEUES, tgOutboxJobId } from '@repo/shared';
import { Queue } from 'bullmq';
import { CLOCK } from '../../../../common/clock/clock';
import { ClockModule } from '../../../../common/clock/clock.module';
import { AppConfigModule } from '../../../../config/config.module';
import { buildE2eEnv } from '../../../../config/__tests__/e2e-env';
import { nextTestTelegramId } from '../../../../config/__tests__/test-telegram-id';
import { PrismaModule } from '../../../../infra/prisma/prisma.module';
import { PrismaService } from '../../../../infra/prisma/prisma.service';
import { QueueModule } from '../../../../infra/queue/queue.module';
import { RedisModule } from '../../../../infra/redis/redis.module';
import { NotificationsModule } from '../../notifications.module';
import { NOTIFY_QUEUE_NAMES } from '../../notify.worker';
import { TgOutboxEnqueuer } from '../../tg-outbox.enqueuer';
import { TG_OUTBOX_SENDER } from '../../tg-outbox.sender';
import { TG_OUTBOX_QUEUE_NAME } from '../../tg-outbox.worker';
import {
  FakeSender,
  obliterateNotifyQueues,
  privateNotifyQueueNames,
  telegramError,
  waitFor,
} from '../../__tests__/tg-outbox.e2e-helpers';
import { broadcastMessageId, broadcastPageJobId } from '../broadcast-pager';
import { BroadcastScheduler } from '../broadcast-scheduler';

// The broadcast send engine (docs/07 «Rassilka», D-106) on real Postgres (*_test) + real Redis +
// a real outbox worker on a PRIVATE queue; only the Telegram transport is fake.
// The audience is `active` within 1 day of a fake clock years ahead: only this file's users have
// a lastSeenAt there, so other suites' users are never paged.
const NOON = new Date('2031-06-16T07:00:00Z'); // 12:00 Tashkent, outside the quiet hours
const env = {
  ...buildE2eEnv(),
  TELEGRAM_BOT_MODE: 'polling' as const,
  // 1/s -> 4 users a page, so six users take two pages and an empty one.
  BROADCAST_RATE_PER_SEC: 1,
};
const AUDIENCE = { kind: 'active', days: 1 };

describe('broadcast engine (real Redis + Postgres, fake transport)', () => {
  const queueName = `tg-outbox-bc-${randomUUID()}`;
  const notifyNames = privateNotifyQueueNames('bc');
  const queue = new Queue(queueName, {
    connection: { url: env.REDIS_URL },
    defaultJobOptions: {
      ...QUEUE_JOB_DEFAULTS[QUEUES.TG_OUTBOX],
      backoff: { type: 'fixed', delay: 50 },
    },
  });
  const sender = new FakeSender();
  const clock = { now: () => NOON };
  const userIds: string[] = [];
  const broadcastIds: string[] = [];
  const shas: string[] = [];
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let adminId: string;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        AppConfigModule.forRoot(env),
        ClockModule,
        PrismaModule,
        RedisModule,
        QueueModule.forRole('api'),
        NotificationsModule,
      ],
    })
      .overrideProvider(TG_OUTBOX_SENDER)
      .useValue(sender)
      .overrideProvider(TG_OUTBOX_QUEUE_NAME)
      .useValue(queueName)
      .overrideProvider(TgOutboxEnqueuer)
      .useValue(new TgOutboxEnqueuer(queue))
      .overrideProvider(NOTIFY_QUEUE_NAMES)
      .useValue(notifyNames)
      .overrideProvider(CLOCK)
      .useValue(clock)
      .compile();
    moduleRef.useLogger(false);
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    const admin = await prisma.client.adminUser.create({
      data: {
        telegramId: BigInt(nextTestTelegramId()),
        name: 'bc e2e',
        role: 'OWNER',
        isActive: false,
      },
      select: { id: true },
    });
    adminId = admin.id;
  });

  afterAll(async () => {
    await moduleRef.close();
    await queue.obliterate({ force: true });
    await queue.close();
    await obliterateNotifyQueues(notifyNames, env.REDIS_URL);
    const db = prisma.client;
    await db.broadcast.deleteMany({ where: { id: { in: broadcastIds } } });
    await db.mediaAsset.deleteMany({ where: { sha256: { in: shas } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.adminUser.deleteMany({ where: { id: adminId } });
    await prisma.client.$disconnect();
  });

  const user = async (extra: { marketingOptOut?: boolean; locale?: 'uz' | 'ru' } = {}) => {
    const row = await prisma.client.user.create({
      data: {
        telegramId: BigInt(nextTestTelegramId()),
        referralCode: `bce${randomBytes(6).toString('hex')}`,
        lastSeenAt: new Date(NOON.getTime() - 3_600_000),
        ...extra,
      },
      select: { id: true, telegramId: true },
    });
    userIds.push(row.id);
    return { id: row.id, chatId: row.telegramId.toString() };
  };

  const broadcast = async (extra: { status?: string; imageSha256?: string } = {}) => {
    const status = extra.status ?? 'SENDING';
    const row = await prisma.client.broadcast.create({
      data: {
        textUz: 'Salom <b>hammaga</b>',
        textRu: 'Привет всем',
        audience: AUDIENCE,
        status,
        startedAt: status === 'DRAFT' ? null : NOON,
        finishedAt: status === 'CANCELLED' ? NOON : null,
        createdById: adminId,
        imageSha256: extra.imageSha256 ?? null,
      },
      select: { id: true },
    });
    broadcastIds.push(row.id);
    return row.id;
  };

  const row = (id: string) => prisma.client.broadcast.findUniqueOrThrow({ where: { id } });
  /** Nothing left to run on the private queue (every message sent, skipped or failed). */
  const drained = () =>
    waitFor(async () => {
      const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'prioritized');
      return Object.values(counts).every((n) => n === 0);
    }, 25_000);
  const done = (id: string) => waitFor(async () => (await row(id)).status === 'DONE', 25_000);
  const scheduler = () => moduleRef.get(BroadcastScheduler);

  // One SENDING at a time (Broadcast_one_sending): a test that failed half-way leaves none behind.
  beforeEach(() =>
    prisma.client.broadcast.updateMany({
      where: { id: { in: broadcastIds }, status: 'SENDING' },
      data: { status: 'CANCELLED', finishedAt: NOON },
    }),
  );

  it('pages the audience, skips the opted out, counts sent and blocked, marks the 403 user', async () => {
    sender.broadcasts.length = 0;
    const users = [
      await user(),
      await user({ locale: 'ru' }),
      await user(),
      await user(),
      await user(),
    ];
    const optedOut = await user({ marketingOptOut: true });
    const blocker = users[4];
    if (blocker === undefined) throw new Error('fixture');
    sender.broadcastScript = (m) =>
      m.chatId === blocker.chatId
        ? Promise.reject(telegramError(403, 'Forbidden: bot was blocked by the user'))
        : Promise.resolve({ photoFileId: null });
    const id = await broadcast();
    expect(await scheduler().start(id)).toBe(true);
    await done(id);
    await drained();
    const r = await row(id);
    expect(r).toMatchObject({ sentCount: 4, blockedCount: 1, failCount: 0 });
    const chats = sender.broadcasts.map((m) => m.chatId);
    expect(new Set(chats).size).toBe(4);
    expect(chats).not.toContain(optedOut.chatId);
    expect(sender.broadcasts.find((m) => m.chatId === users[1]?.chatId)?.html).toBe('Привет всем');
    expect(sender.broadcasts.find((m) => m.chatId === users[0]?.chatId)?.html).toBe(
      'Salom &lt;b&gt;hammaga&lt;/b&gt;',
    );
    const blocked = await prisma.client.user.findUniqueOrThrow({ where: { id: blocker.id } });
    expect(blocked.botBlockedAt).not.toBeNull();
    sender.broadcastScript = (m) =>
      Promise.resolve({ photoFileId: m.photo === null ? null : 'AgACfake_file_id' });
  });

  it('a page re-run after a crash (before its cursor was saved) sends nobody twice', async () => {
    sender.broadcasts.length = 0;
    const id = await broadcast();
    // The crashed run queued these two messages, then died before moving the cursor.
    const crashed = [await user(), await user()];
    const outbox = moduleRef.get(TgOutboxEnqueuer);
    for (const u of crashed) {
      await outbox.enqueueBroadcast(broadcastMessageId(id, u.id), {
        broadcastId: id,
        chatId: u.chatId,
        userId: u.id,
        locale: 'uz',
      });
    }
    await drained();
    // The retry runs the same page from the same (unsaved) cursor: same job ids, no new sends.
    await scheduler().start(id);
    await done(id);
    await drained();
    for (const u of crashed) {
      expect(sender.broadcasts.filter((m) => m.chatId === u.chatId)).toHaveLength(1);
    }
    const chats = sender.broadcasts.map((m) => m.chatId);
    expect(new Set(chats).size).toBe(chats.length);
    expect((await row(id)).sentCount).toBe(chats.length);
  });

  it('the resumer re-adds a missing page job on its second look', async () => {
    sender.broadcasts.length = 0;
    const id = await broadcast(); // SENDING, but nobody queued its first page
    await scheduler().resume();
    expect(await queue.getJob(broadcastPageJobId(id, null))).toBeUndefined();
    await scheduler().resume();
    await done(id);
  });

  it('a cancelled broadcast sends nothing, even a message already queued', async () => {
    sender.broadcasts.length = 0;
    const u = await user();
    const id = await broadcast({ status: 'CANCELLED' });
    const messageId = broadcastMessageId(id, u.id);
    await moduleRef.get(TgOutboxEnqueuer).enqueueBroadcast(messageId, {
      broadcastId: id,
      chatId: u.chatId,
      userId: u.id,
      locale: 'uz',
    });
    await waitFor(async () => (await (await queue.getJob(messageId))?.isCompleted()) === true);
    expect(sender.broadcasts).toHaveLength(0);
    expect((await row(id)).sentCount).toBe(0);
  });

  it('picture: the owner test uploads the bytes once, every user send reuses the file_id', async () => {
    sender.broadcasts.length = 0;
    const bytes = randomBytes(64);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    shas.push(sha256);
    await prisma.client.mediaAsset.create({
      data: {
        sha256,
        mime: 'image/png',
        bytes,
        sizeBytes: 64,
        width: 1,
        height: 1,
        createdById: adminId,
      },
    });
    const id = await broadcast({ status: 'DRAFT', imageSha256: sha256 });
    const owner = String(nextTestTelegramId());
    const testId = tgOutboxJobId('bctest', id, randomUUID().replaceAll('-', '_'), 'uz');
    await moduleRef
      .get(TgOutboxEnqueuer)
      .enqueueBroadcast(testId, { broadcastId: id, chatId: owner, userId: null, locale: 'uz' });
    await waitFor(() => sender.broadcasts.length === 1);
    expect(sender.broadcasts[0]?.photo).toMatchObject({ kind: 'bytes', filename: `${sha256}.png` });
    await waitFor(async () => (await row(id)).photoFileId === 'AgACfake_file_id');
    expect((await row(id)).sentCount).toBe(0); // the test counts nowhere

    await prisma.client.broadcast.update({
      where: { id },
      data: { status: 'SENDING', startedAt: NOON },
    });
    await scheduler().start(id);
    await done(id);
    await drained();
    expect(sender.broadcasts.length).toBeGreaterThan(1);
    const userSends = sender.broadcasts.slice(1);
    expect(userSends.every((m) => m.photo?.kind === 'fileId')).toBe(true);
  });
});
