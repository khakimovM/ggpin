import { BuypinApiKey } from '../../../config/buypin-env';
import type { PrepareContext } from '../../fulfillment-adapter';
import { BuypinClient } from '../buypin-client';
import type { PurchaseEnd } from '../buypin-health';
import { BuypinHttp } from '../buypin-http';
import { BuypinOrders } from '../buypin-orders';
import { BuypinRateLimiter } from '../buypin-rate-limit';
import { BuypinAdapter, buypinExternalRef } from '../buypin.adapter';
import { TEST_KEY, fakeBuypin, type Reply } from './buypin-fakes';

// The adapter over the real client, limiter and parsers; only fetch is a fake.

export const ORDER = 'cm9orderid000000000000001';
export const PACK = 'pubg-mobile-buykos-v2/60uc';
export const REF = buypinExternalRef(ORDER);
export const signal = () => new AbortController().signal;

export const context = (over: {
  code?: string;
  fields?: Record<string, string>;
  ref?: string | null;
}): PrepareContext => ({
  orderId: ORDER,
  userId: 'cm9user',
  attemptNo: 1,
  product: { id: 'p', slug: 'pubg-mobile' },
  sku: { id: 's', quantity: 60, supplierSku: over.code ?? PACK },
  recipient: {
    fields: over.fields ?? { playerId: '512345678', displayName: 'Ali' },
    providerRef: over.ref === undefined ? 'pubg-mobile/512345678' : over.ref,
  },
});

export const item = (id: string, price = 0.9) => ({
  id,
  name: id,
  price,
  currency: 'USD',
  is_active: true,
  stock: 5,
});
export const LIST = { success: true, data: [item('60uc'), item('325uc', 4.5)] };

export function setup(...replies: readonly Reply[]) {
  const { fetch, seen } = fakeBuypin(...replies);
  const http = new BuypinHttp({ fetch, key: new BuypinApiKey(TEST_KEY) });
  const limiter = new BuypinRateLimiter();
  const client = new BuypinClient(http, limiter);
  const ended = jest.fn((_end: PurchaseEnd) => undefined);
  const buying = jest.fn((_cost: bigint, _userId: string) => ended);
  const covers = jest.fn((_cost: bigint) => Promise.resolve(true));
  const adapter = new BuypinAdapter({
    client,
    orders: new BuypinOrders(http, client, limiter),
    health: { health: () => 'OK', covers, affords: (cost) => cost <= 5n, buying },
    surchargeBps: 333,
  });
  return { adapter, seen, limiter, ended, buying, covers };
}
