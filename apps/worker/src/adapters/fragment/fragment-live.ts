import type { WorkerConfig } from '../../config/config.module';
import { parsePayAddresses } from '../../config/ton-env-live';
import { linkMinValiditySec } from '../../ton/ton-tokens';
import type { FragmentAlerts } from './fragment-alerts';
import { UNVERIFIED_FRAGMENT_PARSER, type FragmentParser } from './fragment-answers';
import { FragmentApiClient } from './fragment-api-client';
import { nodeFetch } from './fragment-factories';
import { HEALTH_TTL_PERIODS, type FragmentHealth } from './fragment-health';
import { FragmentHttp, type FragmentFetch } from './fragment-http';
import type { FragmentRateLimiter } from './fragment-rate-limit';
import type { FragmentSessionRepository } from './fragment-session.repository';
import type { FragmentSessionStore } from './fragment-session.store';
import { FragmentAdapter } from './fragment.adapter';

// The real FRAGMENT adapter of a live worker (phase 5 S8), wired from the worker's one Fragment
// session (repository + encrypted store, AdaptersModule) and its fail-closed health. Called by
// buildAdapterRegistry on the live branch only, so Node's fetch never reaches a dry-run process.
//
// The session counts as usable while the keep-alive's last OK is at most HEALTH_TTL_PERIODS
// periods old: the same window after which the API stops trusting the published health.
//
// `parser`: UNVERIFIED_FRAGMENT_PARSER until phase 2 of S8 builds the parse layer from the
// owner's recorded fixtures (TODO(fixtures)); with it the adapter stays DOWN.

export interface LiveFragmentDeps {
  readonly sessions: FragmentSessionRepository;
  readonly store: FragmentSessionStore;
  readonly health: Pick<FragmentHealth, 'liveAdapterHealth'>;
  /** The worker's one Fragment budget (AdaptersModule): every caller of fragment.com spends it. */
  readonly limiter: FragmentRateLimiter;
  /** The owner hears `fragmentAdapterDown` when the adapter's latch closes. */
  readonly alerts: Pick<FragmentAlerts, 'adapterDown'>;
  readonly fetch?: FragmentFetch;
  readonly parser?: FragmentParser;
}

/** How old the keep-alive's last OK may be for the real adapter to use the session. */
export function liveSessionMaxOkAgeMs(config: Pick<WorkerConfig, 'FRAGMENT_KEEPALIVE_EVERY_MS'>) {
  return config.FRAGMENT_KEEPALIVE_EVERY_MS * HEALTH_TTL_PERIODS;
}

export function buildLiveFragmentAdapter(
  config: WorkerConfig,
  deps: LiveFragmentDeps,
): FragmentAdapter {
  const maxOkAgeMs = liveSessionMaxOkAgeMs(config);
  const client = new FragmentApiClient({
    http: new FragmentHttp({ fetch: deps.fetch ?? nodeFetch }),
    sessions: deps.sessions,
    store: deps.store,
    limiter: deps.limiter,
    maxOkAgeMs,
  });
  return new FragmentAdapter({
    client,
    parser: deps.parser ?? UNVERIFIED_FRAGMENT_PARSER,
    sessionHealth: () => deps.health.liveAdapterHealth(maxOkAgeMs),
    payAddresses: new Set(parsePayAddresses(config.FRAGMENT_PAY_ADDRESSES, config.TON_NETWORK).raw),
    linkMinValidityMs: linkMinValiditySec(config.TON_SEND_VALID_SEC) * 1_000,
    // adapterDown logs its own failures and never rejects.
    onLatch: (cause) => void deps.alerts.adapterDown(cause),
  });
}
