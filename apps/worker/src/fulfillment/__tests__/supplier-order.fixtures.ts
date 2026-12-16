import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@repo/db';
import { namespacedProviderRef } from '../../adapters/provider-ref';
import { SIM_GAMES_ADAPTER } from '../../adapters/simulator/simulated-games-prices';
import type { OrderFixture } from './fulfill-e2e.fixtures';

// A game order (player id, USDT, the simulated game supplier) as POST /orders creates it: born PAID
// with its PURCHASE debit, priced by the pack's supplier code (D-108 (1)).

let counter = 0;
const tag = (): string =>
  `${Date.now().toString(36)}${(++counter).toString(36)}${randomBytes(3).toString('hex')}`;

export const GAME_QUANTITY = 86;
/** 86 x 15 000 micro-USDT, the simulator's price. */
export const GAME_COST_MICRO_USDT = 1_290_000n;
export const GAME_PRICE_TIYIN = 1_795_100n;

/** A player nobody else in the shared test database has (the lookup matches by player and code). */
export const playerId = (): string =>
  `7${String(Date.now())}${String(process.pid % 1_000)}${String(++counter)}`;

export interface GameOrderOptions {
  /** Another order of the same customer. */
  readonly userId?: string;
  readonly adapter?: string;
  readonly supplierSku?: string;
}

async function newUser(db: PrismaClient, t: string): Promise<string> {
  const user = await db.user.create({
    data: {
      telegramId: BigInt(`7${String(Date.now()).slice(-9)}${String(counter)}`),
      referralCode: `gam${t}`,
    },
  });
  await db.wallet.create({ data: { userId: user.id } });
  return user.id;
}

export async function paidGameOrder(
  db: PrismaClient,
  player: string = playerId(),
  // The handle another adapter may have issued for the same player.
  providerRef: string = namespacedProviderRef(SIM_GAMES_ADAPTER, `sim_${player}`),
  options: GameOrderOptions = {},
): Promise<OrderFixture & { readonly player: string }> {
  const t = tag();
  const { adapter = SIM_GAMES_ADAPTER, supplierSku = 'sim/86' } = options;
  const userId = options.userId ?? (await newUser(db, t));
  const product = await db.product.create({
    data: {
      slug: `gam-prod-${t}`,
      category: { create: { slug: `gam-cat-${t}`, nameUz: 'O‘yin', nameRu: 'Игра' } },
      nameUz: 'O‘yin',
      nameRu: 'Игра',
      imageUrl: 'https://example.test/g.png',
      deliveryType: 'GAME_ID',
      inputSchema: [{ key: 'playerId', type: 'digits', min: 5, max: 20, label: 'fields.playerId' }],
      routes: { create: { adapter, priority: 1 } },
      skus: {
        create: {
          quantity: GAME_QUANTITY,
          labelUz: '86 💎',
          labelRu: '86 💎',
          supplierSku,
          markupBps: 1000,
        },
      },
    },
    include: { skus: true },
  });
  const skuId = product.skus[0]?.id;
  if (skuId === undefined) throw new Error('the pack was not created');
  const fxRate = await db.fxRate.create({
    data: { pair: 'USDT_UZS', rate: '12650', source: 'fulfill-e2e' },
  });
  const costSnapshot = await db.costSnapshot.create({
    data: {
      productId: product.id,
      skuId,
      adapter,
      currency: 'USDT',
      basisQuantity: GAME_QUANTITY,
      costMinor: GAME_COST_MICRO_USDT,
      supplierSku,
      source: 'fulfill-e2e',
    },
  });
  const common = {
    userId,
    productId: product.id,
    skuId,
    quantity: GAME_QUANTITY,
    recipient: { playerId: player, displayName: `SimPlayer_${player}` },
    providerRef,
    costCurrency: 'USDT',
    costMinor: GAME_COST_MICRO_USDT,
    fxRateId: fxRate.id,
    priceTiyin: GAME_PRICE_TIYIN,
    maxCostMinor: (GAME_COST_MICRO_USDT * 110n) / 100n,
  } as const;
  const quote = await db.quote.create({
    data: { ...common, costSnapshotId: costSnapshot.id, expiresAt: new Date(Date.now() + 600_000) },
  });
  const order = await db.$transaction(async (tx) => {
    const created = await tx.order.create({
      data: {
        ...common,
        quoteId: quote.id,
        status: 'PAID',
        idempotencyKey: `key-${t}`,
        requestHash: 'hash-a',
      },
    });
    await tx.ledgerEntry.create({
      data: {
        userId: created.userId,
        kind: 'PURCHASE',
        amountTiyin: -GAME_PRICE_TIYIN,
        refType: 'ORDER',
        refId: created.id,
      },
    });
    return created;
  });
  return { userId, orderId: order.id, productId: product.id, player };
}
