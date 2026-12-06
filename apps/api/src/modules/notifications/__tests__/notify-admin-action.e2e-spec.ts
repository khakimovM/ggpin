import { randomInt, randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { ownerAlertOutboxJobId, type NotifyJob, type TgOutboxJob } from '@repo/shared';
import { Queue } from 'bullmq';
import { ClockModule } from '../../../common/clock/clock.module';
import { AppConfigModule } from '../../../config/config.module';
import { buildE2eEnv } from '../../../config/__tests__/e2e-env';
import { PrismaModule } from '../../../infra/prisma/prisma.module';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { QueueModule } from '../../../infra/queue/queue.module';
import { RedisModule } from '../../../infra/redis/redis.module';
import { NotificationsModule } from '../notifications.module';
import { NotifyConsumer } from '../notify.consumer';
import { TgOutboxEnqueuer } from '../tg-outbox.enqueuer';

// 9B-M3 (Q4, Q8): the owners' adminAction alert says who acted, read from the AuditLog row the
// job names. The job keeps its ids-only shape `{ kind, alert, refId }` (a job queued before this
// change renders the same way). Real Postgres (*_test) and Redis DB 15; the outbox is a PRIVATE
// queue that is read back and obliterated: nothing here can reach api.telegram.org.
const OWNER_CHAT = '7000000002';

describe('notify consumer: adminAction "Kim" line (real Postgres + Redis)', () => {
  const env = buildE2eEnv({ OWNER_ALERT_CHAT_ID: OWNER_CHAT });
  const outboxName = `tg-outbox-notify-admin-e2e-${randomUUID()}`;
  const outboxQueue = new Queue(outboxName, { connection: { url: env.REDIS_URL } });
  let moduleRef: TestingModule;
  let consumer: NotifyConsumer;
  let prisma: PrismaService;
  const adminIds: string[] = [];

  const sentText = async (refId: string): Promise<string | undefined> => {
    const data: NotifyJob = { kind: 'OWNER_ALERT', alert: 'adminAction', refId };
    await expect(consumer.handle({ id: `n-${refId}`, data }, 'api')).resolves.toBe('queued');
    const job = await outboxQueue.getJob(ownerAlertOutboxJobId(data, OWNER_CHAT));
    return (job?.data as TgOutboxJob | undefined)?.text;
  };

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
      .overrideProvider(TgOutboxEnqueuer)
      .useValue(new TgOutboxEnqueuer(outboxQueue))
      .compile();
    moduleRef.useLogger(false);
    await moduleRef.init();
    consumer = moduleRef.get(NotifyConsumer);
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    // AuditLog is append-only (trigger); its rows stay. The admins have no FK from it.
    await prisma.client.adminUser.deleteMany({ where: { id: { in: adminIds } } });
    await outboxQueue.obliterate({ force: true });
    await outboxQueue.close();
    await moduleRef.close();
  });

  it('an admin: name (escaped once) and the role the row recorded, in words', async () => {
    const admin = await prisma.client.adminUser.create({
      data: {
        telegramId: BigInt(9_100_000_000 + randomInt(1, 99_999_999)),
        name: '<b>& e2e',
        role: 'SUPPORT',
        isActive: false,
      },
    });
    adminIds.push(admin.id);
    const audit = await prisma.client.auditLog.create({
      data: {
        actorType: 'ADMIN',
        actorId: admin.id,
        action: 'WALLET_ADJUST',
        targetType: 'User',
        targetId: 'notify-e2e-user',
        after: { adminRole: 'OPERATOR' },
      },
    });
    expect(await sentText(audit.id)).toBe(
      `🛠 Admin amali: WALLET_ADJUST\nKim: &lt;b&gt;&amp; e2e (Operator)\nAudit: ${audit.id}`,
    );
  });

  it('an admin renamed after the action: the name the row recorded (9B-M SA F3)', async () => {
    const admin = await prisma.client.adminUser.create({
      data: {
        telegramId: BigInt(9_100_000_000 + randomInt(1, 99_999_999)),
        name: 'Old e2e',
        role: 'OPERATOR',
        isActive: true,
      },
    });
    adminIds.push(admin.id);
    const audit = await prisma.client.auditLog.create({
      data: {
        actorType: 'ADMIN',
        actorId: admin.id,
        action: 'WALLET_ADJUST',
        targetType: 'User',
        targetId: 'notify-e2e-user',
        after: { adminRole: 'OPERATOR', adminName: 'Old e2e' },
      },
    });
    await prisma.client.adminUser.update({ where: { id: admin.id }, data: { name: 'New e2e' } });
    expect(await sentText(audit.id)).toBe(
      `🛠 Admin amali: WALLET_ADJUST
Kim: Old e2e (Operator)
Audit: ${audit.id}`,
    );
  });

  it('the CLI: "CLI (<operator>)" from after.operator', async () => {
    const audit = await prisma.client.auditLog.create({
      data: {
        actorType: 'CLI',
        actorId: null,
        action: 'CARD_RESUME',
        targetType: 'TopupCard',
        targetId: 'notify-e2e-card',
        after: { operator: 'e2e-owner' },
      },
    });
    expect(await sentText(audit.id)).toBe(
      `🛠 Admin amali: CARD_RESUME\nKim: CLI (e2e-owner)\nAudit: ${audit.id}`,
    );
  });
});
