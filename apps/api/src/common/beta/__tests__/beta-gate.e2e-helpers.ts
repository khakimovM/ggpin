import { randomBytes } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { QUEUES, walletCacheKey } from '@repo/shared';
import type { Queue } from 'bullmq';
import { createConfirmedPayment } from '../../../__tests__/confirmed-payment';
import {
  queueJobIds,
  removeJobsAddedSince,
} from '../../../infra/queue/__tests__/queue-jobs-cleanup';
import {
  buildOrdersCatalog,
  insertQuote,
  type OrdersCatalog,
} from '../../../modules/orders/__tests__/orders-e2e.fixtures';
import { orderCreateLimitKey } from '../../../modules/orders/orders.service';
import {
  newKey,
  type PaymentsE2e,
  type Reply,
  type TestUser,
} from '../../../modules/payments/__tests__/payments-e2e.helpers';
import { topupRateKey } from '../../../modules/payments/topup-limits';

/**
 * The closed beta suites (D-73 (12)) on top of the payments e2e app, which also serves
 * POST /orders. Call inside a nested describe so these hooks run while the app is up.
 */
export function useBetaGateE2e(e2e: PaymentsE2e) {
  let catalog: OrdersCatalog | undefined;
  const fulfillBefore = { ids: new Set<string>() };
  const userIds: string[] = [];
  const fulfillQueue = (): Queue => e2e.app().get<Queue>(getQueueToken(QUEUES.FULFILL_ORDER));

  beforeAll(async () => {
    fulfillBefore.ids = new Set(await queueJobIds(fulfillQueue()));
    catalog = await buildOrdersCatalog(e2e.db(), randomBytes(4).toString('hex'));
  });

  afterAll(async () => {
    const keys = userIds.flatMap((id) => [orderCreateLimitKey(id), walletCacheKey(id)]);
    if (keys.length > 0) await e2e.redis().del(...keys);
    await removeJobsAddedSince(fulfillQueue(), fulfillBefore.ids);
  });

  /** A Mini App user; `telegramId` moves it onto that (allowlisted) Telegram account. */
  const user = async (telegramId?: bigint): Promise<TestUser> => {
    const created = await e2e.newUser();
    userIds.push(created.id);
    if (telegramId !== undefined) {
      await e2e.db().user.update({ where: { id: created.id }, data: { telegramId } });
    }
    return created;
  };

  /** Money in the wallet (a CONFIRMED payment and its TOPUP) and a live quote of the user. */
  const fundedQuote = async (userId: string): Promise<string> => {
    const db = e2e.db();
    const amountTiyin = 5_000_000n;
    const paymentId = await createConfirmedPayment(db, userId, amountTiyin);
    await db.ledgerEntry.create({
      data: { userId, kind: 'TOPUP', amountTiyin, refType: 'PAYMENT', refId: paymentId },
    });
    await e2e.redis().del(walletCacheKey(userId));
    if (catalog === undefined) throw new Error('the catalog is not built yet');
    return (await insertQuote(db, catalog, userId)).id;
  };

  const order = (u: TestUser, body: object, key: string | null = newKey()): Promise<Reply> =>
    e2e.send(
      'POST',
      '/orders',
      { ...u.bearer, ...(key === null ? {} : { 'idempotency-key': key }) },
      body,
    );

  /** Everything a money entry point could have written for this user. */
  const writes = async (userId: string) => {
    const db = e2e.db();
    const [orders, purchases, intents, orderRate, topupRate] = await Promise.all([
      db.order.count({ where: { userId } }),
      db.ledgerEntry.count({ where: { userId, kind: 'PURCHASE' } }),
      db.paymentIntent.count({ where: { userId, provider: 'P2P_CARD' } }),
      e2e.redis().exists(orderCreateLimitKey(userId)),
      e2e.redis().exists(topupRateKey(userId)),
    ]);
    return { orders, purchases, intents, orderRate, topupRate };
  };

  return { user, fundedQuote, order, writes };
}

export const NOTHING_WRITTEN = { orders: 0, purchases: 0, intents: 0, orderRate: 0, topupRate: 0 };
