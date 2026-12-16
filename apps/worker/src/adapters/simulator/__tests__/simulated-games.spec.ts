import { Test } from '@nestjs/testing';
import { RecipientCheckResultSchema } from '@repo/shared';
import { buildTestEnv } from '../../../config/__tests__/test-env';
import { WorkerConfigModule, type WorkerConfig } from '../../../config/config.module';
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

// The simulated game supplier (D-107, D-108): its scenarios, a new order for every `send` (no
// idempotency key, like the real one), and that it does not exist where real money could be meant.
// What the core makes of its answers: fulfill-supplier-orders.e2e-spec.ts.

const DRY = { NODE_ENV: 'test', FULFILLMENT_DRY_RUN: true };
const PRODUCT = { id: 'p1', slug: 'some-game' };
const MLBB = { playerId: '0012345678901234567', zone: '0231' };
const signal = new AbortController().signal;

let script: SimulatorScript;
let games: SimulatedGamesAdapter;
beforeEach(() => {
  script = new SimulatorScript();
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

/** `confirm` as the core calls it: about the order id the supplier gave. */
const ask = (ctx: PrepareContext, supplierOrderId: string) =>
  games.confirm(ctx, `sim-games-${ctx.orderId}`, { signal, supplierOrderId });

const listFor = (ctx: PrepareContext) =>
  games.lookup({ context: ctx, sentAfter: new Date(), sentBefore: new Date(), known: [], signal });

async function sendOne(ctx: PrepareContext) {
  const answer = await games.send(ctx, await prepared(ctx));
  const id = script.gameOrders.all().at(-1)?.id ?? '';
  return { answer, id };
}

describe('send: no idempotency key, every call is another order', () => {
  it('a repeated send tops up twice, under two ids: only the core can prevent it', async () => {
    const ctx = context('o-1');
    const first = await sendOne(ctx);
    const second = await sendOne(ctx);
    expect(first.answer).toEqual({
      status: 'SENT',
      externalRef: 'sim-games-o-1',
      response: { simulated: true },
      supplierOrderId: first.id,
    });
    expect(second.id).not.toBe(first.id);
    expect(games.carriedOut()).toEqual(['sim-games-o-1', 'sim-games-o-1']);
    expect(await ask(ctx, first.id)).toMatchObject({ status: 'DELIVERED' });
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

  it('an order id it never gave is UNKNOWN: not delivered, not "not sent"', async () => {
    expect(await ask(context('o-2'), 'sim-order-9')).toMatchObject({ status: 'UNKNOWN' });
  });
});

describe('the D-108 scenarios, by the player id', () => {
  beforeEach(() => {
    script.gameOrders.slowTopupMs = 60_000;
    script.gameOrders.lateIdMs = 60_000;
  });
  afterEach(() => jest.useRealTimers());

  const later = () => jest.useFakeTimers({ now: Date.now() + 61_000, doNotFake: ['nextTick'] });

  it('40800*: no answer and never in the list; 40801*: no answer, but in the list', async () => {
    const gone = context('o-gone', { playerId: '4080012345' });
    expect((await sendOne(gone)).answer).toMatchObject({ status: 'UNKNOWN' });
    expect(await listFor(gone)).toEqual({ status: 'FOUND', supplierOrderIds: [] });

    const lost = context('o-lost', { playerId: '4080112345' });
    const { answer, id } = await sendOne(lost);
    expect(answer).toMatchObject({ status: 'UNKNOWN' });
    expect(await listFor(lost)).toEqual({ status: 'FOUND', supplierOrderIds: [id] });
    expect(games.carriedOut()).toHaveLength(2);
  });

  it('20200*: PENDING first, delivered later', async () => {
    const ctx = context('o-slow', { playerId: '2020012345' });
    const { answer, id } = await sendOne(ctx);
    expect(answer).toMatchObject({ status: 'SENT', supplierOrderId: id });
    expect(await ask(ctx, id)).toEqual({ status: 'PENDING', supplierOrderId: id });
    later();
    expect(await ask(ctx, id)).toMatchObject({ status: 'DELIVERED', supplierOrderId: id });
  });

  it('20201*: taken without an id, in the list only later', async () => {
    const ctx = context('o-late', { playerId: '2020112345' });
    const sentAt = new Date();
    const { answer, id } = await sendOne(ctx);
    expect(answer).toEqual({
      status: 'SENT',
      externalRef: 'sim-games-o-late',
      response: { simulated: true },
    });
    expect(await listFor(ctx)).toEqual({ status: 'FOUND', supplierOrderIds: [] });
    later();
    const query = { context: ctx, sentAfter: sentAt, sentBefore: new Date(), known: [], signal };
    expect(await games.lookup(query)).toEqual({ status: 'FOUND', supplierOrderIds: [id] });
  });

  it('50000*: named, then finally FAILED', async () => {
    const ctx = context('o-failed', { playerId: '5000012345' });
    const { id } = await sendOne(ctx);
    expect(await ask(ctx, id)).toMatchObject({
      status: 'NOT_DELIVERED',
      supplierStatus: 'FAILED',
    });
  });

  it('lookup lists only the same code, player and zone', async () => {
    const ctx = context('o-a');
    const { id } = await sendOne(ctx);
    await sendOne(context('o-b', { ...MLBB, zone: '0232' }));
    await sendOne(context('o-c', { playerId: MLBB.playerId }));
    const other = { ...context('o-d'), sku: { id: 's2', quantity: 172, supplierSku: 'mlbb/172' } };
    await sendOne(other);
    expect(await listFor(ctx)).toEqual({ status: 'FOUND', supplierOrderIds: [id] });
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
