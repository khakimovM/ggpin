import { Module } from '@nestjs/common';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/config.module';
import { BuypinAlerts } from './buypin-alerts';
import { BuypinClient } from './buypin-client';
import { BUYPIN_CLIENT, BuypinHealth } from './buypin-health';
import { BuypinHttp, type BuypinFetch } from './buypin-http';
import { BuypinRateLimiter } from './buypin-rate-limit';

const nodeFetch: BuypinFetch = (url, init) => fetch(url, init);

/**
 * The worker's BuyPin client, or null when nothing may be asked: BUYPIN_MODE=off or a dry run
 * (buypin-env.ts gives no config then; the dry run is checked here too). Node's fetch is handed over
 * only on the other branch, so an off or dry-run process holds no function that reaches buypin.net.
 */
export function buildBuypinClient(
  config: Pick<WorkerConfig, 'BUYPIN' | 'FULFILLMENT_DRY_RUN'>,
  liveFetch: BuypinFetch = nodeFetch,
): BuypinClient | null {
  if (config.BUYPIN === undefined || config.FULFILLMENT_DRY_RUN) return null;
  const http = new BuypinHttp({ fetch: liveFetch, key: config.BUYPIN.key });
  return new BuypinClient(http, new BuypinRateLimiter());
}

// The read half of the BuyPin supplier (D-108): one client (one request budget) and the account
// watch. No adapter is registered yet, so the router never picks BUYPIN and nothing is bought.
@Module({
  providers: [
    {
      provide: BUYPIN_CLIENT,
      inject: [WORKER_CONFIG],
      useFactory: (config: WorkerConfig) => buildBuypinClient(config),
    },
    BuypinAlerts,
    BuypinHealth,
  ],
  exports: [BUYPIN_CLIENT, BuypinHealth],
})
export class BuypinModule {}
