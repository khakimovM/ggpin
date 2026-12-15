import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { RecipientCheckResultSchema } from '@repo/shared';
import { buildTestEnv } from '../../../config/__tests__/test-env';
import { WorkerConfigModule, type WorkerConfig } from '../../../config/config.module';
import type { AttemptRow, AttemptsRepository } from '../../../fulfillment/attempts.repository';
import type { FulfillReviewer } from '../../../fulfillment/fulfill-review';
import { FulfillSupplierRunner } from '../../../fulfillment/fulfill-supplier.runner';
import type { FulfillmentNotifier } from '../../../fulfillment/fulfillment-notifier';
import { PrismaModule } from '../../../infra/prisma/prisma.module';
import { RedisModule } from '../../../infra/redis/redis.module';
import { COST_SOURCES, type CostSource } from '../../../pricing-sync/cost-sources/cost-source';
import { dryRunConfig } from '../../../pricing-sync/__tests__/pricing-fakes';
import { PriceSyncProcessor } from '../../../pricing-sync/price-sync.processor';
import { PriceSyncScheduler } from '../../../pricing-sync/price-sync.scheduler';
import { PricingSyncModule } from '../../../pricing-sync/pricing-sync.module';
import { NotifyQueueStub } from '../../__tests__/notify-queue-stub';
import { AdapterTransientError, type PrepareContext } from '../../fulfillment-adapter';
import { SimulatedGamesPrices } from '../simulated-games-prices';
import { SimulatedGamesAdapter } from '../simulated-games.adapter';
import { SimulatorRefusedError } from '../simulator-guard';
import { SimulatorScript } from '../simulator-script';

// The simulated game supplier (D-107): its scenarios, one top-up per order id whatever is repeated,
// and that it does not exist where real money could be meant.

const DRY = { NODE_ENV: 'test', FULFILLMENT_DRY_RUN: true };
const PRODUCT = { id: 'p1', slug: 'some-game' };
const MLBB = { playerId: '0012345678901234567', zone: '0231' };
const signal = new AbortController().signal;

const script = new SimulatorScript();
let games: SimulatedGamesAdapter;
beforeEach(() => {
  games = new SimulatedGamesAdapter(DRY, script);
});
afterEach(() => jest.restoreAllMocks());

function context(
  orderId: string,
  fields: Readonly<Record<string, string>> = MLBB,
  providerRef = `sim_${Object.values(fields).join('_')}`,
): PrepareContext {
  return {
    orderId,
    userId: 'cm0user1',
    attemptNo: 1,
    product: PRODUCT,
    sku: { id: 's1', quantity: 86, supplierSku: 'mlbb/86' },
    // As the order stores it: the confirmed name beside the form's values.
    recipient: { fields: { ...fields, displayName: 'SimPlayer' }, providerRef },
  };
}

async function prepared(ctx: PrepareContext) {
  const result = await games.prepare(ctx);
  if (result.status !== 'READY') throw new Error(`expected READY, got ${result.status}`);
  return result.prepared;
}

describe('validateRecipient and the prepare re-check', () => {
  it.each([
    ['PUBG shape', { playerId: '5123456789' }, 'sim_5123456789'],
    ['MLBB shape, the id stays text', MLBB, 'sim_0012345678901234567_0231'],
  ])('%s: FOUND with a handle and a name; prepare accepts exactly that handle', async (...row) => {
    const [, input, providerRef] = row;
    const found = await games.validateRecipient(PRODUCT, input, signal);
    const displayName = `SimPlayer_${input.playerId}`;
    expect(RecipientCheckResultSchema.parse(found)).toEqual({
      status: 'FOUND',
      providerRef,
      displayName,
    });
    expect(await games.prepare(context('o', input, providerRef))).toMatchObject({
      status: 'READY',
      prepared: {
        costCurrency: 'USDT',
        costMinor: 1_290_000n,
        request: { supplierSku: 'mlbb/86' },
        externalRef: 'sim-games-o',
      },
    });
    expect(await games.prepare(context('o', input, `${providerRef}9`))).toEqual({
      status: 'RECIPIENT_CHANGED',
    });
  });

  it('40400*: NOT_FOUND, and gone at prepare', async () => {
    const input = { playerId: '4040012345', zone: '1001' };
    expect(await games.validateRecipient(PRODUCT, input, signal)).toEqual({ status: 'NOT_FOUND' });
    expect(await games.prepare(context('o', input))).toEqual({ status: 'RECIPIENT_GONE' });
  });

  it('50300*, another form or an aborted call: UNAVAILABLE, never "no"', async () => {
    const down = { playerId: '5030012345' };
    const otherForms: Readonly<Record<string, string>>[] = [
      {},
      { username: 'alice' },
      { ...MLBB, zoneId: '1' },
    ];
    for (const input of [down, ...otherForms]) {
      expect(await games.validateRecipient(PRODUCT, input, signal)).toEqual({
        status: 'UNAVAILABLE',
      });
    }
    expect(await games.validateRecipient(PRODUCT, MLBB, AbortSignal.abort())).toEqual({
      status: 'UNAVAILABLE',
    });
    await expect(games.prepare(context('o', down))).rejects.toThrow(AdapterTransientError);
  });

  it('a Telegram product, a line without a pack or a pack without a code is neither priced nor prepared', async () => {
    const stars = { ...context('o'), product: { id: 'p2', slug: 'telegram-premium' } };
    const typed = { ...context('o'), sku: { id: null, quantity: 86, supplierSku: 'mlbb/86' } };
    const noCode = { ...context('o'), sku: { id: 's1', quantity: 86 } };
    for (const ctx of [stars, typed, noCode]) {
      expect(await games.prepare(ctx)).toMatchObject({ status: 'REFUSED', code: 'PRODUCT' });
      await expect(games.quote(ctx.product, ctx.sku)).rejects.toThrow('no simulated price');
    }
  });
});

describe('send: the order id is the idempotency key', () => {
  it('a repeated send (a later attempt number too) answers the same and tops up once', async () => {
    const ctx = context('o-1');
    const payout = await prepared(ctx);
    const sent = { status: 'SENT', externalRef: 'sim-games-o-1', response: { simulated: true } };
    expect(await games.send(ctx, payout)).toEqual(sent);
    expect(await games.send({ ...ctx, attemptNo: 2 }, payout)).toEqual(sent);
    expect(games.carriedOut()).toEqual(['sim-games-o-1']);
    expect(await games.confirm(ctx, 'sim-games-o-1')).toMatchObject({ status: 'DELIVERED' });
  });

  it('NOT_SENT and a foreign reference top up nothing', async () => {
    script.set('o-refused', 'NOT_SENT');
    const refused = context('o-refused');
    expect(await games.send(refused, await prepared(refused))).toMatchObject({
      status: 'NOT_SENT',
      proof: { kind: 'MANUAL' },
    });
    const foreign = await prepared(context('o-other'));
    expect(await games.send(context('o-3'), foreign)).toMatchObject({ status: 'UNKNOWN' });
    expect(games.carriedOut()).toEqual([]);
  });

  it('PRICE_UP doubles the cost at prepare', async () => {
    script.set('o-up', 'PRICE_UP');
    expect((await prepared(context('o-up'))).costMinor).toBe(2_580_000n);
  });

  it('a reference it never took is UNKNOWN, not delivered and not "not sent"', async () => {
    expect(await games.confirm(context('o-2'), 'sim-games-o-2')).toMatchObject({
      status: 'UNKNOWN',
    });
  });
});

describe('sent, then no answer: the real supplier runner sends the order to NEEDS_REVIEW', () => {
  const attempt = (orderId: string) =>
    ({ id: `a-${orderId}`, externalRef: `sim-games-${orderId}` }) as AttemptRow;

  function runnerWith() {
    const review = jest.fn(() => Promise.resolve(true));
    const attempts = {
      markSent: jest.fn(() => Promise.resolve()),
      deliver: jest.fn(() => Promise.resolve(true)),
      failProven: jest.fn(() => Promise.resolve(true)),
      ageMs: () => Promise.resolve(1_000),
    };
    const runner = new FulfillSupplierRunner(
      attempts as unknown as AttemptsRepository,
      { send: jest.fn() } as unknown as FulfillmentNotifier,
      { review } as unknown as FulfillReviewer,
      { pollMs: 1, confirmTimeoutMs: 1_000, orderLockTtlMs: 1, settleBusyPauseMs: 1 },
    );
    return { runner, review, attempts };
  }

  it.each([
    ['the answer to send is lost (40800*)', 'o-lost', '4080012345', 'ADAPTER_ERROR'],
    ['the status never becomes final (TIMEOUT)', 'o-slow', '5123456789', 'CONFIRM_TIMEOUT'],
  ])('%s: review, no next attempt; a resumed run never sends again', async (...row) => {
    const [, orderId, playerId, reason] = row;
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    script.set('o-slow', 'TIMEOUT');
    const { runner, review, attempts } = runnerWith();
    const ctx = context(orderId, { playerId });
    const payout = await prepared(ctx);
    const send = jest.spyOn(games, 'send');

    await expect(runner.run(ctx, attempt(orderId), games, payout)).resolves.toBe('DONE');
    expect(review).toHaveBeenLastCalledWith(orderId, `a-${orderId}`, reason, expect.anything());
    await expect(runner.run(ctx, attempt(orderId), games, null)).resolves.toBe('DONE');
    expect(review).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(games.carriedOut()).toEqual([`sim-games-${orderId}`]);
    expect(attempts.deliver).not.toHaveBeenCalled();
    expect(attempts.failProven).not.toHaveBeenCalled();
  });
});

describe('closed where real money could be meant', () => {
  const PROD_DRY: WorkerConfig = { ...buildTestEnv(), NODE_ENV: 'production' };

  it.each([
    ['production dry run', { NODE_ENV: 'production', FULFILLMENT_DRY_RUN: true }],
    ['production live', { NODE_ENV: 'production', FULFILLMENT_DRY_RUN: false }],
    ['development live', { NODE_ENV: 'development', FULFILLMENT_DRY_RUN: false }],
  ])('%s: neither the adapter nor its prices can be built', (_, env) => {
    expect(() => new SimulatedGamesAdapter(env, script)).toThrow(SimulatorRefusedError);
    expect(() => new SimulatedGamesPrices(env)).toThrow(SimulatorRefusedError);
  });

  // Which adapters a process registers: adapter-registry.spec.ts and recipients-production.spec.ts.
  it.each([
    ['production dry run', PROD_DRY, false],
    ['live', dryRunConfig(false), false],
    ['non-production dry run (the contrast)', buildTestEnv(), true],
  ])('%s: whether the price sync has a SIM_GAMES source', async (...row) => {
    const [, config, present] = row;
    const moduleRef = await Test.createTestingModule({
      imports: [
        WorkerConfigModule.forRoot(config),
        PrismaModule,
        RedisModule,
        NotifyQueueStub,
        PricingSyncModule,
      ],
    })
      .overrideProvider(PriceSyncProcessor)
      .useValue({})
      .overrideProvider(PriceSyncScheduler)
      .useValue({})
      .compile();
    try {
      const sources = moduleRef.get<readonly CostSource[]>(COST_SOURCES);
      expect(sources.some((source) => source.adapter === 'SIM_GAMES')).toBe(present);
      expect(sources.length).toBeGreaterThan(0);
    } finally {
      await moduleRef.close();
    }
  });
});
