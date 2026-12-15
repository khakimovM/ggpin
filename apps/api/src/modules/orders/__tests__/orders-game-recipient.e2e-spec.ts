import {
  CreateOrderResponseSchema,
  OrderDetailSchema,
  QUEUES,
  QuoteResponseSchema,
  RecipientCheckRequestSchema,
  ValidateRecipientResponseSchema,
  type RecipientCheckResult,
} from '@repo/shared';
import { Worker } from 'bullmq';
import { RedisService } from '../../../infra/redis/redis.service';
import { PriceBookService } from '../../pricing/price-book.service';
import { quoteLimitKey } from '../../quotes/quotes.service';
import { recipientTokenKey } from '../../recipients/recipient-token.store';
import { recipientCheckLimitKey } from '../../recipients/recipients.service';
import { COST_NANO, MAX_COST_NANO, PRICE_TIYIN } from './orders-e2e.fixtures';
import { newKey, useOrdersE2e, type TestUser } from './orders-e2e.helpers';

// D-107: a recipient of more than one field (Mobile Legends: player id + zone) goes the whole API
// way, validate -> quote -> order -> read, as the text the customer typed. The worker is a stand-in
// that answers FOUND; the price is stubbed, because an order keeps its FX and cost rows for good and
// fresh ones would price the other suites' products (pricing has its own suites).
const PLAYER_ID = '0012345678901234567'; // leading zeros, beyond Number.MAX_SAFE_INTEGER
const ZONE = '0231';
const PROVIDER_REF = 'GAME_E2E:handle-42';
const FIELDS = { playerId: PLAYER_ID, zone: ZONE };

describe('a game order (e2e): validate, quote, order, read', () => {
  const t = useOrdersE2e();

  // Its own describe: these hooks must end before the harness's own close the app.
  describe('Mobile Legends shape', () => {
    const asked: unknown[] = [];
    const redisKeys: string[] = [];
    const jobIds: string[] = [];
    const queue = () => t.queue(QUEUES.VALIDATE_RECIPIENT);
    let worker: Worker | undefined;
    let productId = '';
    let skuId = '';

    beforeAll(async () => {
      const { productId: starsId } = t.catalog();
      const stars = await t.db().product.findUniqueOrThrow({ where: { id: starsId } });
      const product = await t.db().product.create({
        data: {
          slug: `${stars.slug}-game`,
          categoryId: stars.categoryId,
          nameUz: 'Game',
          nameRu: 'Game',
          imageUrl: '/images/x.png',
          deliveryType: 'GAME_ID',
          inputSchema: [
            { key: 'playerId', type: 'digits', min: 5, max: 20, label: 'fields.playerId' },
            { key: 'zone', type: 'digits', min: 3, max: 5, label: 'fields.zone' },
          ],
          isActive: true,
        },
      });
      productId = product.id;
      const sku = await t.db().sku.create({
        data: {
          productId,
          quantity: 86,
          labelUz: '86 olmos',
          labelRu: '86 алмазов',
          markupBps: 1000,
        },
      });
      skuId = sku.id;
      // As in recipients-e2e.helpers.ts: the real queue on the e2e Redis starts empty, or the
      // stand-in would answer another suite's leftover job.
      await queue().drain(true);
      for (const type of ['completed', 'failed', 'wait', 'delayed'] as const) {
        await queue().clean(0, 10_000, type);
      }
      worker = new Worker(
        QUEUES.VALIDATE_RECIPIENT,
        (job): Promise<RecipientCheckResult> => {
          if (job.id !== undefined) jobIds.push(job.id);
          asked.push(RecipientCheckRequestSchema.parse(job.data));
          return Promise.resolve({
            status: 'FOUND',
            providerRef: PROVIDER_REF,
            displayName: 'Layla',
          });
        },
        {
          connection: { url: t.env.REDIS_URL, maxRetriesPerRequest: null },
          skipStalledCheck: true,
        },
      );
    });

    // The order keeps its product for good (Restrict): it is only taken out of the catalog.
    afterAll(async () => {
      await worker?.close();
      for (const id of jobIds) await queue().remove(id);
      const redis = t.app().get(RedisService).client;
      if (redisKeys.length > 0) await redis.del(...redisKeys);
      if (productId !== '') {
        await t.db().product.update({ where: { id: productId }, data: { isActive: false } });
      }
    });

    const post = async (path: string, user: TestUser, payload: object) => {
      const res = await t.app().inject({
        method: 'POST',
        url: `/api/v1${path}`,
        headers: user.bearer,
        payload,
      });
      return { status: res.statusCode, data: res.json<{ data?: unknown }>().data };
    };

    it('player id and zone reach the order as typed; the handle stays inside', async () => {
      const { fxRateId, costSnapshotId } = t.catalog();
      jest.spyOn(t.app().get(PriceBookService), 'price').mockResolvedValue({
        costCurrency: 'TON',
        costMinor: COST_NANO,
        maxCostMinor: MAX_COST_NANO,
        priceTiyin: PRICE_TIYIN,
        fxRateId,
        costSnapshotId,
      });
      const user = await t.newUser();
      redisKeys.push(recipientCheckLimitKey(user.id), quoteLimitKey(user.id));
      await t.fund(user.id, 1_000_000n);

      const incomplete = await post('/recipients/validate', user, {
        productId,
        input: { playerId: PLAYER_ID },
      });
      expect(incomplete.status).toBe(400);

      const checked = await post('/recipients/validate', user, {
        productId,
        input: { zone: ZONE, playerId: ` ${PLAYER_ID} ` },
      });
      expect(checked.status).toBe(200);
      const { recipientToken } = ValidateRecipientResponseSchema.parse(checked.data);
      redisKeys.push(recipientTokenKey(recipientToken));
      expect(asked).toEqual([{ productId, input: FIELDS }]);

      const quoted = await post('/quotes', user, { productId, skuId, recipientToken });
      expect(quoted.status).toBe(201);
      const quote = QuoteResponseSchema.parse(quoted.data);
      // Strict: a game recipient has no `username` key.
      expect(quote.recipient).toStrictEqual({ displayName: 'Layla', fields: FIELDS });

      const placed = await t.order(user, quote.quoteId, { key: newKey() });
      expect(placed.status).toBe(201);
      const { order } = CreateOrderResponseSchema.parse(placed.body.data);
      expect(order.recipient).toEqual({ displayName: 'Layla', fields: FIELDS });
      expect(order.skuLabel).toBe('86 olmos');
      // What the worker will read: flat, beside the handle in its own column.
      const row = await t.db().order.findUniqueOrThrow({ where: { id: order.id } });
      expect(row.recipient).toEqual({ ...FIELDS, displayName: 'Layla' });
      expect(row.providerRef).toBe(PROVIDER_REF);

      const read = await t.get(`/orders/${order.id}`, user);
      expect(read.status).toBe(200);
      const detail = OrderDetailSchema.parse(read.body.data);
      expect(detail.recipient).toEqual({ displayName: 'Layla', fields: FIELDS });
      const russian = await t.get(`/orders/${order.id}?locale=ru`, user);
      expect(OrderDetailSchema.parse(russian.body.data).skuLabel).toBe('86 алмазов');
      for (const answer of [checked.data, quoted.data, placed.body, read.body]) {
        expect(JSON.stringify(answer)).not.toContain(PROVIDER_REF);
      }
    });
  });
});
