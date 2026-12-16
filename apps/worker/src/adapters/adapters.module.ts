import { Module } from '@nestjs/common';
import { WORKER_CONFIG, type WorkerConfig } from '../config/config.module';
import { AdapterRouter } from '../fulfillment/adapter-router';
import { SIMULATOR_SCRIPT, buildAdapterRegistry } from '../fulfillment/adapter-registry';
import { FULFILL_ADAPTERS } from '../fulfillment/fulfill-tokens';
import type { BuypinAdapter } from './buypin/buypin.adapter';
import { BUYPIN_PAYOUT, BuypinModule } from './buypin/buypin.module';
import { FragmentAlerts } from './fragment/fragment-alerts';
import { FragmentHealth } from './fragment/fragment-health';
import { buildLiveFragmentAdapter } from './fragment/fragment-live';
import { FragmentRateLimiter } from './fragment/fragment-rate-limit';
import { FragmentSessionRepository } from './fragment/fragment-session.repository';
import { FRAGMENT_SESSION_KEY, FragmentSessionStore } from './fragment/fragment-session.store';
import { SimulatorScript } from './simulator/simulator-script';

// The ONE set of fulfillment adapters of the worker process (phase 5 S3b, CR #8): which adapters
// exist is decided by one factory (adapter-registry.ts, plan §8: simulators only in a
// non-production dry run, the real FRAGMENT adapter only in a live mainnet worker, S8; BUYPIN beside
// it with BUYPIN_MODE=live, D-108), and every
// consumer that reaches a provider — fulfill-order (FulfillmentModule), validate-recipient
// (RecipientsModule), the cost sync and the order reconciler — imports this module, so the
// adapter holding the Fragment session is built once per process.
// The Fragment session lives here too (S8): the encrypted store, the repository, the health and
// the one request budget (FragmentRateLimiter, S8 round 2 CR #8). The real adapter reads and
// refreshes the cookie jar through them; the keep-alive (FragmentSessionModule, which imports
// this module) probes and writes the same rows. The session KEY is provided here for the store
// alone and is not exported (CR #9): no importing module can inject it.
// Prisma, Redis and the notify queue come from the worker's global modules.
@Module({
  imports: [BuypinModule],
  providers: [
    { provide: SIMULATOR_SCRIPT, useFactory: () => new SimulatorScript() },
    {
      provide: FRAGMENT_SESSION_KEY,
      inject: [WORKER_CONFIG],
      useFactory: (config: WorkerConfig) => config.FRAGMENT_SESSION_ENC_KEY,
    },
    { provide: FragmentRateLimiter, useFactory: () => new FragmentRateLimiter() },
    FragmentSessionStore,
    FragmentSessionRepository,
    FragmentHealth,
    FragmentAlerts,
    {
      provide: FULFILL_ADAPTERS,
      inject: [
        WORKER_CONFIG,
        SIMULATOR_SCRIPT,
        FragmentHealth,
        FragmentSessionRepository,
        FragmentSessionStore,
        FragmentRateLimiter,
        FragmentAlerts,
        BUYPIN_PAYOUT,
      ],
      useFactory: (
        config: WorkerConfig,
        script: SimulatorScript,
        health: FragmentHealth,
        sessions: FragmentSessionRepository,
        store: FragmentSessionStore,
        limiter: FragmentRateLimiter,
        alerts: FragmentAlerts,
        buypin: BuypinAdapter | null,
      ) =>
        buildAdapterRegistry(
          config,
          script,
          health,
          () => buildLiveFragmentAdapter(config, { sessions, store, health, limiter, alerts }),
          buypin,
        ),
    },
    AdapterRouter,
  ],
  exports: [
    SIMULATOR_SCRIPT,
    FULFILL_ADAPTERS,
    AdapterRouter,
    FragmentRateLimiter,
    FragmentSessionStore,
    FragmentSessionRepository,
    FragmentHealth,
  ],
})
export class AdaptersModule {}
