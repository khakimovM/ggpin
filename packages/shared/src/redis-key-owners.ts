// Who may read or write which Redis keys (P11-S6, SA L-3), in the style of QUEUES_BY_PROCESS: one map
// the production ACL template (deploy/env/redis-users.acl.example) must match token for token. The
// unit test redis-key-owners.test.ts compares every role line of the template with the tokens built
// here; the role suites (`npm run test:roles -w worker`) run the deny matrix from it on a real Redis.
// A new key prefix in code is added here first, then to the ACL file (deploy/COMPOSE.md "Redis users");
// redis-key-scan.test.ts reads the sources and fails when the code builds a key this map misses.
import { queuesOfProcess, type QueueProcess } from './queues';

/**
 * - `rw`: read and write (`~pattern`);
 * - `r`: read only (`%R~pattern`): the api reads the other roles' health keys, never fakes them;
 * - `del`: DEL only (selector `(+del %W~pattern)`): the worker roles invalidate the wallet cache.
 */
export type RedisKeyAccess = 'rw' | 'r' | 'del';

export interface RedisKeyOwner {
  /** The ACL key glob exactly as the ACL file spells it. */
  readonly pattern: string;
  /** One concrete key under the pattern (the role suites use it). */
  readonly sample: string;
  /** Access per process; a process missing here may neither read nor write the pattern. */
  readonly access: Readonly<Partial<Record<QueueProcess, RedisKeyAccess>>>;
  /** Where the keys are built, for people (not checked). */
  readonly code: string;
}

/** The ACL user each process logs in as (the fulfillment container is the `worker` user). */
export const REDIS_ACL_USER_OF_PROCESS: Readonly<
  Record<QueueProcess, 'api' | 'worker' | 'bankfeed'>
> = {
  api: 'api',
  fulfillment: 'worker',
  bankfeed: 'bankfeed',
};

/** Every non-queue key prefix in api, worker and bankfeed code (BullMQ queues: QUEUES_BY_PROCESS). */
export const REDIS_KEY_OWNERS: readonly RedisKeyOwner[] = [
  {
    pattern: 'wallet:*',
    sample: 'wallet:aclsample',
    access: { api: 'rw', fulfillment: 'del', bankfeed: 'del' },
    code: 'shared wallet/cache-keys.ts walletCacheKey; api wallet-cache.ts; worker wallet-cache-invalidator.ts',
  },
  {
    // Phase 10 S3: the cashback coin balance; the fulfillment role deletes it after an EARN commit.
    pattern: 'coins:*',
    sample: 'coins:aclsample',
    access: { api: 'rw', fulfillment: 'del' },
    code: 'shared wallet/cache-keys.ts coinsCacheKey; api coins-cache.ts; worker rewards/coins-cache-invalidator.ts',
  },
  {
    pattern: 'rl:*',
    sample: 'rl:order:aclsample',
    access: { api: 'rw' },
    code: 'api rate limits: rl:order, rl:pay, rl:topup, rl:quote, rl:rcpt, rl:webapp (fixed-window-counter.ts)',
  },
  {
    pattern: 'rcpt:*',
    sample: 'rcpt:busy:aclsample',
    access: { api: 'rw' },
    code: 'api recipient-token.store.ts (rcpt:<sha256>), recipient-check.gate.ts (rcpt:busy:<userId>)',
  },
  {
    pattern: 'owner-otp:*',
    sample: 'owner-otp:aclsample',
    access: { api: 'rw' },
    code: 'api common/admin/owner-otp/owner-otp.ts ownerOtpKey',
  },
  {
    pattern: 'admin-otp:*',
    sample: 'admin-otp:aclsample',
    access: { api: 'rw' },
    code: 'api admin/confirm/admin-otp.keys.ts adminOtpKey (admin step-up code, p9)',
  },
  {
    pattern: 'admin-otp-daily:*',
    sample: 'admin-otp-daily:aclsample:20261130',
    access: { api: 'rw' },
    code: 'api admin/confirm/admin-otp.keys.ts adminOtpQuotaKey (p9)',
  },
  {
    pattern: 'adm:login-origin:*',
    sample: 'adm:login-origin:aclsample',
    access: { api: 'rw' },
    code: 'api admin/auth/admin-login-origin.store.ts (p9)',
  },
  {
    // Missing here and in the ACL from 2026-12-10 to 12-17: every call got NOPERM and the readers
    // fail open, so the admin login lock was off in production (the next three entries likewise).
    pattern: 'adm:login-fail:*',
    sample: 'adm:login-fail:aclsample',
    access: { api: 'rw' },
    code: 'api admin/auth/admin-login-guard.ts adminLoginFailureKey (K15: 10 wrong codes / 30 min)',
  },
  {
    pattern: 'adm:login-cleanup',
    sample: 'adm:login-cleanup',
    access: { api: 'rw' },
    code: 'api admin/auth/admin-login-guard.ts ADMIN_LOGIN_CLEANUP_KEY (K15)',
  },
  {
    pattern: 'adm:session-ip:*',
    sample: 'adm:session-ip:aclsample:0123456789abcdef',
    access: { api: 'rw' },
    code: 'api admin/auth/admin-session-watch.ts newIpKey (K15)',
  },
  {
    // Redis keys (AdminThrottle.firstInWindow), not only the outbox job ids of the same alerts.
    pattern: 'adm:alert:*',
    sample: 'adm:alert:login-flood:aclsample',
    access: { api: 'rw' },
    code: 'api admin/auth/admin-login-limits.service.ts adminCodeQuotaAlertKey, admin-login-start.gate.ts adminLoginFloodAlertKey (K15)',
  },
  {
    pattern: 'adm:log:*',
    sample: 'adm:log:code-refused:aclsample',
    access: { api: 'rw' },
    code: 'api admin/common/admin-throttle.ts adminCodeRefusedLogKey (p9)',
  },
  {
    pattern: 'adm:dash:*',
    sample: 'adm:dash:aclsample',
    access: { api: 'rw' },
    code: 'api admin/dashboard/admin-dashboard.cache.ts DASHBOARD_CACHE_PREFIX (p9)',
  },
  {
    pattern: 'tg:login-contact:*',
    sample: 'tg:login-contact:1',
    access: { api: 'rw' },
    code: 'api telegram/login-contact-store.ts',
  },
  {
    pattern: 'tg-outbox:chat:*',
    sample: 'tg-outbox:chat:1',
    access: { api: 'rw' },
    code: 'api notifications/tg-outbox.gate-key.ts chatGateKey, tg-outbox.slots.ts chatGridKey/chatLanesKey/chatSeenKey',
  },
  {
    pattern: 'notify:*',
    sample: 'notify:defer:aclsample',
    access: { api: 'rw' },
    code: 'api notifications/notify-api-keys.repository.ts notifyDeferKey, notifyStaleKey, notifyCapKey (P11-S6 rounds 5-6)',
  },
  {
    pattern: 'payments:methods',
    sample: 'payments:methods',
    access: { api: 'rw' },
    code: 'api payments/payment-methods.service.ts PAYMENT_METHODS_CACHE_KEY',
  },
  {
    pattern: 'worker:watchdog:*',
    sample: 'worker:watchdog:last-seen',
    access: { api: 'rw' },
    code: 'api notifications/watchdog.repository.ts (last-seen, bankfeed-last-seen, queue-watch)',
  },
  {
    pattern: 'bankfeed:*',
    sample: 'bankfeed:heartbeat',
    access: { bankfeed: 'rw', api: 'r' },
    code: 'shared wallet/cache-keys.ts BANK_FEED_HEARTBEAT_KEY, health.ts BANKFEED_PROCESS_HEARTBEAT_KEY',
  },
  {
    pattern: 'lock:bank-feed',
    sample: 'lock:bank-feed',
    access: { bankfeed: 'rw' },
    code: 'shared wallet/cache-keys.ts BANK_FEED_LEADER_KEY (worker bank-feed/client/leader-lock.ts)',
  },
  {
    pattern: 'worker:heartbeat',
    sample: 'worker:heartbeat',
    access: { fulfillment: 'rw', api: 'r' },
    code: 'shared health.ts WORKER_HEARTBEAT_KEY',
  },
  {
    pattern: 'fragment:health',
    sample: 'fragment:health',
    access: { fulfillment: 'rw', api: 'r' },
    code: 'shared fulfillment/health-keys.ts FRAGMENT_HEALTH_KEY',
  },
  {
    // The api reads the published supplier health for the admin catalog (route `health`, docs/04).
    pattern: 'adapter:health:*',
    sample: 'adapter:health:FRAGMENT',
    access: { fulfillment: 'rw', api: 'r' },
    code: 'shared fulfillment/health-keys.ts adapterHealthKey (worker adapter-health publisher, api adapter-health.reader.ts)',
  },
  {
    pattern: 'lock:order:*',
    sample: 'lock:order:aclsample',
    access: { fulfillment: 'rw' },
    code: 'worker fulfillment/order-lock.ts orderLockKey',
  },
  {
    pattern: 'lock:ton-wallet',
    sample: 'lock:ton-wallet',
    access: { fulfillment: 'rw' },
    code: 'worker ton/ton-tokens.ts TON_WALLET_LOCK_KEY',
  },
  {
    pattern: 'fulfill:abandoned:*',
    sample: 'fulfill:abandoned:aclsample',
    access: { fulfillment: 'rw' },
    code: 'worker fulfillment/abandon-counter.ts abandonKey',
  },
  {
    // D-87 (5): the packs whose fixed price was last seen below its loss floor
    // (`fixedPriceFloorTiyin`: cost + TON fee + minimum margin + the worst-case reward reserve).
    pattern: 'fixed-price:below:*',
    sample: 'fixed-price:below:aclsample',
    access: { fulfillment: 'rw' },
    code: 'worker pricing-sync/fixed-price-state.ts fixedPriceBelowKey',
  },
];

/** Pub/sub channels per process: none (no role publishes or subscribes; `resetchannels`, no `&`). */
export const REDIS_CHANNEL_OWNERS: readonly {
  readonly channel: string;
  readonly access: Readonly<Partial<Record<QueueProcess, 'publish' | 'subscribe'>>>;
}[] = [];

/** The key, selector and channel tokens a process's ACL line must carry, and nothing else. */
export interface RedisAclTokens {
  /** `~p` and `%R~p` tokens, the `~bull:<queue>:*` ones included. */
  readonly keys: readonly string[];
  /** Selector bodies without the parentheses, e.g. `+del %W~wallet:*`. */
  readonly selectors: readonly string[];
  /** `&channel` tokens. */
  readonly channels: readonly string[];
}

const TOKEN_OF: Readonly<Record<Exclude<RedisKeyAccess, 'del'>, string>> = { rw: '~', r: '%R~' };

export function redisAclTokensOf(process: QueueProcess): RedisAclTokens {
  const keys = queuesOfProcess(process).map((queue) => `~bull:${queue}:*`);
  const selectors: string[] = [];
  for (const owner of REDIS_KEY_OWNERS) {
    const access = owner.access[process];
    if (access === undefined) continue;
    if (access === 'del') selectors.push(`+del %W~${owner.pattern}`);
    else keys.push(`${TOKEN_OF[access]}${owner.pattern}`);
  }
  const channels = REDIS_CHANNEL_OWNERS.filter((c) => c.access[process] !== undefined).map(
    (c) => `&${c.channel}`,
  );
  return { keys, selectors, channels };
}

/** True when `key` falls under the ACL glob `pattern` (only `*` is used in our patterns). */
export function redisPatternMatches(pattern: string, key: string): boolean {
  const escaped = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${escaped.join('.*')}$`).test(key);
}
