import { randomBytes, randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { failAndRefundOrder, transitionOrder } from '@repo/db';
import { notifyJobId, type NotifyJob, type TgOutboxJob } from '@repo/shared';
import { Queue } from 'bullmq';
import { ClockModule } from '../../../common/clock/clock.module';
import { AppConfigModule } from '../../../config/config.module';
import { buildE2eEnv } from '../../../config/__tests__/e2e-env';
import { PrismaModule } from '../../../infra/prisma/prisma.module';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { QueueModule } from '../../../infra/queue/queue.module';
import { RedisModule } from '../../../infra/redis/redis.module';
import {
  buildOrdersCatalog,
  insertPaidOrder,
  insertQuote,
  type OrdersCatalog,
} from '../../orders/__tests__/orders-e2e.fixtures';
import { NotificationsModule } from '../notifications.module';
import { NotifyConsumer } from '../notify.consumer';
import { TgOutboxEnqueuer } from '../tg-outbox.enqueuer';
import { createUser } from './notify-e2e.fixtures';

// Phase 9 S10h on real Postgres (*_test) and Redis DB 15: the refund messages after the REAL
// writers moved the order (the db helpers, with the ledger guards and triggers on), not rows
// shaped by hand. The outbox is a private queue that is read back and obliterated.
describe('notify consumer: refund messages after the real refund writers', () => {
  const env = buildE2eEnv({ MINI_APP_URL: 'https://app.ggpin.test/tg' });
  const outboxQueue = new Queue(`tg-outbox-refund-chain-e2e-${randomUUID()}`, {
    connection: { url: env.REDIS_URL },
  });
  let moduleRef: TestingModule;
  let consumer: NotifyConsumer;
  let prisma: PrismaService;
  let catalog: OrdersCatalog;
  let seq = 0;

  const handle = (data: NotifyJob) => {
    seq += 1;
    return consumer.handle({ id: `rc-${String(seq)}`, data }, 'api');
  };
  const outboxJob = async (data: NotifyJob): Promise<TgOutboxJob | undefined> =>
    (await outboxQueue.getJob(notifyJobId(data)))?.data as TgOutboxJob | undefined;

  const paidOrder = async () => {
    const user = await createUser(prisma.client);
    const quote = await insertQuote(prisma.client, catalog, user.id, {
      recipient: { username: 'e2e_user', displayName: 'E2E' },
    });
    const { orderId } = await insertPaidOrder(prisma.client, quote);
    const order = await prisma.client.order.findUniqueOrThrow({ where: { id: orderId } });
    return { orderId, userId: user.id, total: order.priceTiyin - order.discountTiyin };
  };
  const move = (orderId: string, from: 'PAID' | 'QUEUED', to: 'QUEUED' | 'PROCESSING') =>
    prisma.client.$transaction((tx) => transitionOrder(tx, { orderId, from, to, actor: 'system' }));
  const toProcessing = async (orderId: string) => {
    await move(orderId, 'PAID', 'QUEUED');
    await move(orderId, 'QUEUED', 'PROCESSING');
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
    catalog = await buildOrdersCatalog(prisma.client, randomBytes(4).toString('hex'));
  });

  afterAll(async () => {
    await outboxQueue.obliterate({ force: true });
    await outboxQueue.close();
    await moduleRef.close();
  });

  it('FAILED then REFUNDED by failAndRefundOrder: ORDER_REFUNDED is queued, ORDER_CANCELLED is stale', async () => {
    const { orderId, total } = await paidOrder();
    await toProcessing(orderId);
    await prisma.client.$transaction((tx) =>
      failAndRefundOrder(tx, {
        orderId,
        from: 'PROCESSING',
        reason: 'RECIPIENT_GONE',
        actor: 'system',
      }),
    );
    const refunded: NotifyJob = { kind: 'ORDER_REFUNDED', refId: orderId };
    await expect(handle(refunded)).resolves.toBe('queued');
    expect((await outboxJob(refunded))?.text.normalize('NFKC')).toContain(
      String(total / 100n).replace(/\B(?=(\d{3})+(?!\d))/g, ' '),
    );
    // The same order was failed, not cancelled: the cancel message would be false.
    await expect(handle({ kind: 'ORDER_CANCELLED', refId: orderId })).resolves.toBe(
      'skipped-stale',
    );
    // Never delivered: neither admin refund message may speak of it (CR #6).
    await expect(handle({ kind: 'ORDER_REFUNDED_AFTER_DELIVERY', refId: orderId })).resolves.toBe(
      'skipped-stale',
    );
    const partial: NotifyJob = { kind: 'ORDER_PARTIAL_REFUND', refId: `${orderId}_cmaudit0none` };
    await expect(handle(partial)).resolves.toBe('skipped-stale');
  });

  // CANCELLED to REFUNDED has no exported writer yet (S10e adds cancelAndRefundOrder), and the
  // deferred ledger guard rejects a CANCELLED order left unrefunded, so that chain, and the
  // stale ORDER_REFUNDED it needs, get their real-writer e2e with S10e. The gate itself is
  // covered with fakes in order-notify.renderer.spec.ts.
});
