import { BUYPIN_ADAPTER, type NotifyJob } from '@repo/shared';
import { TEST_KEY, clientOver } from '../../adapters/buypin/__tests__/buypin-fakes';
import { FakeBuypinShop } from '../../adapters/buypin/__tests__/fake-buypin-shop';
import { BuypinAlerts } from '../../adapters/buypin/buypin-alerts';
import { BuypinHealth } from '../../adapters/buypin/buypin-health';
import { BuypinHttp } from '../../adapters/buypin/buypin-http';
import { BuypinOrders } from '../../adapters/buypin/buypin-orders';
import { BuypinRateLimiter } from '../../adapters/buypin/buypin-rate-limit';
import { BuypinAdapter } from '../../adapters/buypin/buypin.adapter';
import { namespacedProviderRef } from '../../adapters/provider-ref';
import { FRAGMENT_UP } from '../../adapters/simulator/__tests__/fragment-health-up';
import { BuypinApiKey } from '../../config/buypin-env';
import { buildAdapterRegistry } from '../adapter-registry';
import type { AdapterRegistry } from '../fulfill-tokens';
import { attemptsOf, ledgerOf, orderRow } from './fulfill-e2e.fixtures';
import type { BootOptions, FulfillE2e } from './fulfill-e2e.harness';
import { paidGameOrder, playerId } from './supplier-order.fixtures';

// The REAL BuyPin adapter, client, limiter and account watch inside the real payout core (Postgres, Redis); only
// buypin.net is a fake that remembers its orders. Beside it the simulators, for Stars.

export const BUYPIN_PACK = 'pubg-mobile-buykos-v2/60uc';

export function buypinE2e(t: FulfillE2e) {
  const shop = new FakeBuypinShop();

  /** The alerts of the account watch, without their hour. */
  const alerts: string[] = [];
  const queue = {
    add: (_name: string, data: NotifyJob) => {
      if ('alert' in data) alerts.push(`${data.alert} ${data.refId.replace(/_\d+$/, '')}`);
      return Promise.resolve({});
    },
  };

  async function adapter(): Promise<BuypinAdapter> {
    const key = new BuypinApiKey(TEST_KEY);
    const http = new BuypinHttp({ fetch: shop.fetch, key });
    const limiter = new BuypinRateLimiter();
    const client = clientOver(shop.fetch, Date.now, undefined, limiter);
    const health = new BuypinHealth(client, new BuypinAlerts(queue), {
      BUYPIN: { mode: 'live', key, costSurchargeBps: 200, minBalanceMicroUsdt: 1_000_000n },
    });
    await health.look();
    const orders = new BuypinOrders(http, client, limiter);
    return new BuypinAdapter({ client, orders, health, surchargeBps: 200 });
  }

  const registry = async (): Promise<AdapterRegistry> =>
    new Map([
      ...buildAdapterRegistry(t.env, t.script, FRAGMENT_UP),
      [BUYPIN_ADAPTER, await adapter()] as const,
    ]);

  return {
    shop,
    /** A worker process that sells through BuyPin. */
    boot: async (options: BootOptions = {}) => t.boot({ adapters: await registry(), ...options }),
    alerts,
    async order(player: string = `5${playerId().slice(-10)}`, supplierSku = BUYPIN_PACK) {
      const ref = namespacedProviderRef(BUYPIN_ADAPTER, `pubg-mobile/${player}`);
      const options = { adapter: BUYPIN_ADAPTER, supplierSku };
      const fixture = await paidGameOrder(t.db, player, ref, options);
      t.track(fixture.orderId);
      return fixture;
    },
    async state({ orderId, player }: { readonly orderId: string; readonly player: string }) {
      const order = await orderRow(t.db, orderId);
      const attempts = await attemptsOf(t.db, orderId);
      const kinds = (await ledgerOf(t.db, orderId)).map(({ kind }) => kind).sort();
      const sold = shop.ordersOf(player);
      return { status: order.status, reason: order.statusReason, attempts, kinds, sold };
    },
  };
}
