import { Logger } from '@nestjs/common';
import type { WorkerConfig } from '../../config/config.module';
import { parsePayAddresses } from '../../config/ton-env-live';
import { TonAddressError, parseTonAddress, rawAddress } from '../../ton/ton-address';
import { linkMinValiditySec } from '../../ton/ton-tokens';
import type { FragmentAlerts } from './fragment-alerts';
import type { FragmentParser } from './fragment-answers';
import { FragmentApiClient } from './fragment-api-client';
import { nodeFetch } from './fragment-factories';
import { HEALTH_TTL_PERIODS, type FragmentHealth } from './fragment-health';
import { FRAGMENT_LINK_LIFETIME_SEC, linkLifetimeFits } from './fragment-payout-link';
import { FragmentHttp, type FragmentFetch } from './fragment-http';
import { RECORDED_FRAGMENT_PARSER } from './fragment-parser';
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
// `parser`: RECORDED_FRAGMENT_PARSER (stage 2, owner 2026-12-02): Telegram Stars and Premium
// verified from the owner's recordings (2026-11-30, 2026-12-07); FRAGMENT_PAY_ADDRESSES must list
// BOTH payees (a Premium payee outside it closes the latch for Stars too, SA I-3 b). The live
// registry exists only on mainnet, and a live
// mainnet worker still refuses to boot until the D-60 (2) second chain source is configured.

export interface LiveFragmentDeps {
  readonly sessions: FragmentSessionRepository;
  readonly store: FragmentSessionStore;
  readonly health: Pick<FragmentHealth, 'liveAdapterHealth'>;
  /** The worker's one Fragment budget (AdaptersModule): every caller of fragment.com spends it. */
  readonly limiter: FragmentRateLimiter;
  /** The owner hears `fragmentAdapterDown` when the adapter's latch closes. */
  readonly alerts: Pick<FragmentAlerts, 'adapterDown' | 'confirmFailed'>;
  readonly fetch?: FragmentFetch;
  readonly parser?: FragmentParser;
}

/** How old the keep-alive's last OK may be for the real adapter to use the session. */
export function liveSessionMaxOkAgeMs(config: Pick<WorkerConfig, 'FRAGMENT_KEEPALIVE_EVERY_MS'>) {
  return config.FRAGMENT_KEEPALIVE_EVERY_MS * HEALTH_TTL_PERIODS;
}

/**
 * The hot wallet a Fragment link must be made out for (owner decision 4), raw; null keeps the
 * adapter DOWN: no TON_WALLET_ADDRESS, or TON_SEND_VALID_SEC too long for Fragment's ~120 s links
 * (SA I-3: every order would end LINK_EXPIRED). Logged once at build, without the address.
 */
export function liveHotWalletRaw(
  config: Pick<WorkerConfig, 'TON_WALLET_ADDRESS' | 'TON_SEND_VALID_SEC'>,
  logger: Pick<Logger, 'error'> = new Logger('FragmentLive'),
): string | null {
  const minValiditySec = linkMinValiditySec(config.TON_SEND_VALID_SEC);
  if (!linkLifetimeFits(minValiditySec)) {
    logger.error(
      `fragment adapter DOWN: a link must stay valid ${String(minValiditySec)} s here but Fragment's ` +
        `live ~${String(FRAGMENT_LINK_LIFETIME_SEC)} s; lower TON_SEND_VALID_SEC`,
    );
    return null;
  }
  const text = config.TON_WALLET_ADDRESS;
  if (text === undefined) {
    logger.error('fragment adapter DOWN: TON_WALLET_ADDRESS is not set');
    return null;
  }
  try {
    return rawAddress(parseTonAddress(text, 'TON_WALLET_ADDRESS'));
  } catch (error) {
    if (!(error instanceof TonAddressError)) throw error;
    logger.error('fragment adapter DOWN: TON_WALLET_ADDRESS is not a TON address');
    return null;
  }
}

export function buildLiveFragmentAdapter(
  config: WorkerConfig,
  deps: LiveFragmentDeps,
): FragmentAdapter {
  const maxOkAgeMs = liveSessionMaxOkAgeMs(config);
  const hotWalletRaw = liveHotWalletRaw(config);
  // Owner 2026-12-02 (Q-1): DOWN by configuration is told to the owner, the boot goes on.
  if (hotWalletRaw === null) void deps.alerts.adapterDown('CONFIG');
  const client = new FragmentApiClient({
    http: new FragmentHttp({ fetch: deps.fetch ?? nodeFetch }),
    sessions: deps.sessions,
    store: deps.store,
    limiter: deps.limiter,
    maxOkAgeMs,
  });
  return new FragmentAdapter({
    client,
    parser: deps.parser ?? RECORDED_FRAGMENT_PARSER,
    sessionHealth: () => deps.health.liveAdapterHealth(maxOkAgeMs),
    payAddresses: new Set(parsePayAddresses(config.FRAGMENT_PAY_ADDRESSES, config.TON_NETWORK).raw),
    linkMinValidityMs: linkMinValiditySec(config.TON_SEND_VALID_SEC) * 1_000,
    hotWalletRaw,
    // adapterDown logs its own failures and never rejects.
    onLatch: (cause) => void deps.alerts.adapterDown(cause),
    // Q-3 B: confirmReq failed every try after DELIVERED (confirmFailed never rejects).
    onConfirmFailed: (orderId) => void deps.alerts.confirmFailed(orderId),
  });
}
