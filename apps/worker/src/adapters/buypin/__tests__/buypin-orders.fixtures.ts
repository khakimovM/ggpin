import { BuypinApiKey } from '../../../config/buypin-env';
import { BuypinClient } from '../buypin-client';
import { BuypinHttp } from '../buypin-http';
import { BuypinOrders, type BuypinLookup } from '../buypin-orders';
import type { BuypinPlayer } from '../buypin-player';
import { BuypinRateLimiter } from '../buypin-rate-limit';
import { TEST_KEY, fakeBuypin, type Reply } from './buypin-fakes';

export const SKU = { game: 'pubg-mobile-buykos-v2', productId: '60uc' } as const;
export const PLAYER: BuypinPlayer = { playerId: '512345678', zone: null };
export const MLBB = { game: 'mobile-legends-global', productId: '86' } as const;
export const SENT = new Date('2026-12-16T10:00:00Z');
export const LATER = new Date('2026-12-16T10:03:00Z');

export function ordersOver(...replies: readonly Reply[]) {
  const { fetch, seen } = fakeBuypin(...replies);
  const http = new BuypinHttp({ fetch, key: new BuypinApiKey(TEST_KEY) });
  const limiter = new BuypinRateLimiter();
  const client = new BuypinClient(http, limiter);
  return { orders: new BuypinOrders(http, client, limiter), client, limiter, seen };
}

export const wanted = (over: Partial<BuypinLookup> = {}): BuypinLookup => ({
  sku: SKU,
  player: PLAYER,
  sentAfter: SENT,
  sentBefore: LATER,
  known: [],
  ...over,
});
