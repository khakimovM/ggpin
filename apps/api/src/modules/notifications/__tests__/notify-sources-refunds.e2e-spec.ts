import { randomBytes } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { ORDER_REFUND_AUDIT_ACTION } from '@repo/shared';
import { appendLedgerEntry } from '@repo/db';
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
import { NotifySourcesRepository } from '../notify-sources.repository';
import { createUser } from './notify-e2e.fixtures';

// Phase 9 S10h on real Postgres (*_test): the two reads that decide whether a refund message is
// still true (an OrderEvent transition, and an audited ADMIN_ACTION refund of THAT order).
describe('NotifySourcesRepository: refund reads (real rows)', () => {
  const env = buildE2eEnv({ MINI_APP_URL: 'https://app.ggpin.test/tg' });
  let moduleRef: TestingModule;
  let repo: NotifySourcesRepository;
  let prisma: PrismaService;
  let catalog: OrdersCatalog;

  const paidOrder = async (userId?: string) => {
    const user = userId === undefined ? await createUser(prisma.client) : { id: userId };
    const quote = await insertQuote(prisma.client, catalog, user.id, {
      recipient: { username: 'e2e_user', displayName: 'E2E' },
    });
    const { orderId } = await insertPaidOrder(prisma.client, quote);
    return { userId: user.id, orderId };
  };
  const audit = (orderId: string, over: { action?: string; targetType?: string } = {}) =>
    prisma.client.auditLog.create({
      data: {
        actorType: 'CLI',
        action: over.action ?? ORDER_REFUND_AUDIT_ACTION,
        targetType: over.targetType ?? 'Order',
        targetId: orderId,
      },
      select: { id: true },
    });
  const refund = (userId: string, auditId: string, amountTiyin: bigint) =>
    prisma.client.$transaction((tx) =>
      appendLedgerEntry(tx, {
        userId,
        kind: 'REFUND',
        amountTiyin,
        refType: 'ADMIN_ACTION',
        refId: auditId,
      }),
    );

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
    }).compile();
    moduleRef.useLogger(false);
    await moduleRef.init();
    repo = moduleRef.get(NotifySourcesRepository);
    prisma = moduleRef.get(PrismaService);
    catalog = await buildOrdersCatalog(prisma.client, randomBytes(4).toString('hex'));
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it('orderMoved: only the exact transition of that order counts', async () => {
    const { orderId } = await paidOrder();
    const other = await paidOrder();
    await prisma.client.orderEvent.createMany({
      data: [
        { orderId, from: 'PAID', to: 'CANCELLED', actor: 'ADMIN' },
        { orderId, from: 'CANCELLED', to: 'REFUNDED', actor: 'ADMIN' },
      ],
    });
    await expect(repo.orderMoved(orderId, 'CANCELLED', 'REFUNDED')).resolves.toBe(true);
    await expect(repo.orderMoved(orderId, 'FAILED', 'REFUNDED')).resolves.toBe(false);
    await expect(repo.orderMoved(orderId, 'REFUNDED', 'CANCELLED')).resolves.toBe(false);
    await expect(repo.orderMoved(other.orderId, 'CANCELLED', 'REFUNDED')).resolves.toBe(false);
  });

  it('orderPartialRefund: the audited ADMIN_ACTION REFUND of that order and customer', async () => {
    const { userId, orderId } = await paidOrder();
    const row = await audit(orderId);
    await refund(userId, row.id, 2_000_000n);
    await expect(repo.orderPartialRefund(orderId, row.id)).resolves.toEqual({
      amountTiyin: 2_000_000n,
    });
  });

  it('orderPartialRefund: null for another order, another customer, another action', async () => {
    const mine = await paidOrder();
    const row = await audit(mine.orderId);
    await refund(mine.userId, row.id, 100n);
    const other = await paidOrder();
    // The same customer's OTHER order: their ledger entry exists, but the audit row names the
    // first order, so the message of this one must not borrow it.
    const sibling = await paidOrder(mine.userId);
    await expect(repo.orderPartialRefund(sibling.orderId, row.id)).resolves.toBeNull();
    // The audit row names another order.
    await expect(repo.orderPartialRefund(other.orderId, row.id)).resolves.toBeNull();
    // Another customer's order, though the audit row is named for it: the entry is not theirs.
    const stranger = await paidOrder();
    const strangerAudit = await audit(stranger.orderId);
    await refund(mine.userId, strangerAudit.id, 100n);
    await expect(repo.orderPartialRefund(stranger.orderId, strangerAudit.id)).resolves.toBeNull();
    // The audit row is another action, or not an Order row.
    for (const over of [{ action: 'WALLET_ADJUST' }, { targetType: 'User' }]) {
      const bad = await audit(mine.orderId, over);
      await refund(mine.userId, bad.id, 100n);
      await expect(repo.orderPartialRefund(mine.orderId, bad.id)).resolves.toBeNull();
    }
    // An audit row without a ledger entry.
    const bare = await audit(mine.orderId);
    await expect(repo.orderPartialRefund(mine.orderId, bare.id)).resolves.toBeNull();
  });
});
