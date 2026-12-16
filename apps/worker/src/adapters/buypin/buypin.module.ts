import { Module } from '@nestjs/common';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/config.module';
import { BuypinAdapter } from './buypin.adapter';
import { BuypinAlerts } from './buypin-alerts';
import { BuypinClient } from './buypin-client';
import { BUYPIN_CLIENT, BuypinHealth } from './buypin-health';
import { BuypinHttp, type BuypinFetch } from './buypin-http';
import { BuypinOrders } from './buypin-orders';
import { BuypinRateLimiter } from './buypin-rate-limit';

const nodeFetch: BuypinFetch = (url, init) => fetch(url, init);

/** The payout adapter, or null: only BUYPIN_MODE=live has one (adapter-registry.ts registers it). */
export const BUYPIN_PAYOUT = Symbol('BUYPIN_PAYOUT');
const BUYPIN_PARTS = Symbol('BUYPIN_PARTS');

type BuypinEnv = Pick<WorkerConfig, 'BUYPIN' | 'FULFILLMENT_DRY_RUN'>;

/** One request budget (and one 429 pause) for everything this process asks BuyPin. */
export interface BuypinParts {
  readonly client: BuypinClient;
  /** What can buy; null unless the mode is `live`. */
  readonly live: { readonly orders: BuypinOrders; readonly surchargeBps: number } | null;
}

/**
 * Null when nothing may be asked: BUYPIN_MODE=off or a dry run (buypin-env.ts gives no config then;
 * the dry run is checked here too). Node's fetch is handed over only on the other branch, so an off
 * or dry-run process holds no function that reaches buypin.net.
 */
export function buildBuypin(
  config: BuypinEnv,
  liveFetch: BuypinFetch = nodeFetch,
): BuypinParts | null {
  if (config.BUYPIN === undefined || config.FULFILLMENT_DRY_RUN) return null;
  const { key, mode, costSurchargeBps } = config.BUYPIN;
  const http = new BuypinHttp({ fetch: liveFetch, key });
  const limiter = new BuypinRateLimiter();
  const client = new BuypinClient(http, limiter);
  // `live` without a surcharge does not boot (buypin-env.ts); checked again, it makes a price.
  if (mode !== 'live' || costSurchargeBps === null) return { client, live: null };
  const orders = new BuypinOrders(http, client, limiter);
  return { client, live: { orders, surchargeBps: costSurchargeBps } };
}

export function buildBuypinPayout(
  parts: BuypinParts | null,
  health: BuypinHealth,
): BuypinAdapter | null {
  if (parts === null || parts.live === null) return null;
  return new BuypinAdapter({ client: parts.client, health, ...parts.live });
}

// The BuyPin supplier (D-108): one client (one request budget), the account watch and, only with
// BUYPIN_MODE=live, the payout adapter. `readonly` can look at everything and buy nothing.
@Module({
  providers: [
    {
      provide: BUYPIN_PARTS,
      inject: [WORKER_CONFIG],
      useFactory: (config: WorkerConfig) => buildBuypin(config),
    },
    {
      provide: BUYPIN_CLIENT,
      inject: [BUYPIN_PARTS],
      useFactory: (parts: BuypinParts | null) => parts?.client ?? null,
    },
    {
      provide: BUYPIN_PAYOUT,
      inject: [BUYPIN_PARTS, BuypinHealth],
      useFactory: buildBuypinPayout,
    },
    BuypinAlerts,
    BuypinHealth,
  ],
  exports: [BUYPIN_CLIENT, BUYPIN_PAYOUT, BuypinHealth],
})
export class BuypinModule {}
