// P11-S6-B2 positive suite, the apps' own keys (plan §8.2): each role does what its code does with
// its keys (locks, counters, heartbeats, caches, health), and ACL LOG stays empty. Worker-side code
// is the real class; api-side Lua is copied from the api (the worker may not import apps/api), with
// the source named next to each copy.
import type { Redis } from 'ioredis';
import {
  ADAPTER_HEALTH_TTL_MS,
  adapterHealthKey,
  decodeAdapterHealth,
  BANK_FEED_HEARTBEAT_KEY,
  BANK_FEED_LEADER_KEY,
  BANKFEED_PROCESS_HEARTBEAT_KEY,
  FRAGMENT_HEALTH_KEY,
  WORKER_HEARTBEAT_KEY,
  walletCacheKey,
} from '@repo/shared';
import { BuypinAlerts } from '../../src/adapters/buypin/buypin-alerts';
import { BuypinHealth } from '../../src/adapters/buypin/buypin-health';
import { FragmentHealth } from '../../src/adapters/fragment/fragment-health';
import { AdapterHealthPublisher } from '../../src/adapters/health-publish/adapter-health.publisher';
import type { FragmentSessionRepository } from '../../src/adapters/fragment/fragment-session.repository';
import { RedisBankFeedBeat } from '../../src/bank-feed/client/heartbeat';
import { LeaderLock, RedisLockStore } from '../../src/bank-feed/client/leader-lock';
import { WalletCacheInvalidator } from '../../src/bank-feed/wallet-cache-invalidator';
import { RedisAbandonCounter } from '../../src/fulfillment/abandon-counter';
import { OrderLock, orderLockKey } from '../../src/fulfillment/order-lock';
import { HeartbeatService } from '../../src/heartbeat/heartbeat.service';
import type { RedisService } from '../../src/infra/redis/redis.service';
import { OrderLockKeyWalk } from '../../src/reconcile/orders/order-lock-keys';
import { TON_WALLET_LOCK_KEY } from '../../src/ton/ton-tokens';
import { aclLog, client, closeClients, describeLog, expectDenied, resetAclLog } from './acl-client';

let ops: Redis;
let api: Redis;
let worker: Redis;
let bankfeed: Redis;
beforeAll(() => {
  ops = client('ops');
  api = client('api');
  worker = client('worker');
  bankfeed = client('bankfeed');
});
afterAll(async () => {
  await closeClients();
});
beforeEach(async () => {
  await resetAclLog(ops);
});
afterEach(async () => {
  expect(describeLog(await aclLog(ops))).toEqual([]);
});

const service = (redis: Redis): RedisService => ({ client: redis }) as unknown as RedisService;
const uid = (label: string): string => `acl${label}${process.pid}${Date.now()}`;

describe('worker (fulfillment) keys', () => {
  it('heartbeat: SET with TTL, then the compare-and-delete EVAL on shutdown', async () => {
    const beat = new HeartbeatService(service(worker), [WORKER_HEARTBEAT_KEY]);
    await beat.beat();
    expect(await worker.pttl(WORKER_HEARTBEAT_KEY)).toBeGreaterThan(0);
    expect(await api.exists(WORKER_HEARTBEAT_KEY)).toBe(1);
    await beat.onModuleDestroy();
    expect(await api.exists(WORKER_HEARTBEAT_KEY)).toBe(0);
  });

  it('order lock: acquire, renew, release (Lua) and the reconciler SCAN finds it', async () => {
    const store = new RedisLockStore(worker);
    const orderId = uid('ord');
    const result = await new OrderLock(store, 30_000).run(orderId, async () => {
      expect(await store.renew(orderLockKey(orderId), 'not-ours', 30_000)).toBe(false);
      const walk = new OrderLockKeyWalk(worker);
      const seen: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        const batch = await walk.next(100);
        seen.push(...batch.orderIds);
        if (batch.wrapped) break;
      }
      expect(seen).toContain(orderId);
      const holder = await walk.holder(orderId);
      return holder.kind;
    });
    expect(result).toEqual({ busy: false, value: 'token' });
    expect(await worker.exists(orderLockKey(orderId))).toBe(0);
  });

  it('TON wallet lock and the abandoned-job counter (INCR + PEXPIRE in Lua)', async () => {
    const store = new RedisLockStore(worker);
    expect(await store.acquire(TON_WALLET_LOCK_KEY, 't1', 5_000)).toBe(true);
    expect(await store.renew(TON_WALLET_LOCK_KEY, 't1', 5_000)).toBe(true);
    await store.release(TON_WALLET_LOCK_KEY, 't1');
    expect(await worker.exists(TON_WALLET_LOCK_KEY)).toBe(0);
    const counter = new RedisAbandonCounter(worker);
    const orderId = uid('ab');
    expect(await counter.bump(orderId)).toBe(1);
    expect(await counter.bump(orderId)).toBe(2);
    expect(await counter.peek(orderId)).toBe(2);
  });

  it('fragment:health is written by the worker and read by the api', async () => {
    // publish/published touch Redis only; the session repository (Postgres) is never called.
    const noSessions = {} as unknown as FragmentSessionRepository;
    const health = new FragmentHealth(service(worker), noSessions);
    await health.publish('ok', 30_000);
    expect(await health.published()).toBe('ok');
    expect(await api.get(FRAGMENT_HEALTH_KEY)).toBe('ok');
    await health.publish(null, 0);
    expect(await api.exists(FRAGMENT_HEALTH_KEY)).toBe(0);
  });

  it('may DEL a wallet cache key (invalidation after a ledger write)', async () => {
    const key = walletCacheKey(uid('w'));
    await api.set(key, '500', 'EX', 60);
    expect(await worker.del(key)).toBe(1);
    expect(await api.get(key)).toBeNull();
  });
});

describe('bankfeed keys', () => {
  it('process heartbeat: SET with TTL and the compare-and-delete EVAL', async () => {
    const beat = new HeartbeatService(service(bankfeed), [BANKFEED_PROCESS_HEARTBEAT_KEY]);
    await beat.beat();
    expect(await api.exists(BANKFEED_PROCESS_HEARTBEAT_KEY)).toBe(1);
    await beat.onModuleDestroy();
    expect(await api.exists(BANKFEED_PROCESS_HEARTBEAT_KEY)).toBe(0);
  });

  it('listener heartbeat, read by the api (BankFeedHealth)', async () => {
    const beat = new RedisBankFeedBeat(bankfeed);
    const now = new Date();
    await beat.beat(now);
    expect(await api.get(BANK_FEED_HEARTBEAT_KEY)).toBe(String(now.getTime()));
    await beat.clear();
    expect(await api.get(BANK_FEED_HEARTBEAT_KEY)).toBeNull();
  });

  it('leader lock lock:bank-feed: take, renew, release', async () => {
    const lock = new LeaderLock(new RedisLockStore(bankfeed), BANK_FEED_LEADER_KEY, 30_000);
    expect(await lock.hold()).toBe(true);
    expect(await lock.hold()).toBe(true);
    expect(lock.isFresh()).toBe(true);
    await lock.release();
    expect(await bankfeed.exists(BANK_FEED_LEADER_KEY)).toBe(0);
  });

  it('wallet cache invalidation after a TOPUP (WalletCacheInvalidator)', async () => {
    const userId = uid('u');
    await api.set(walletCacheKey(userId), '700', 'EX', 60);
    await new WalletCacheInvalidator(service(bankfeed)).invalidate(userId);
    expect(await api.get(walletCacheKey(userId))).toBeNull();
  });
});

// apps/api/src/infra/redis/fixed-window-counter.ts HIT_SCRIPT
const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}`;
// apps/api/src/common/admin/owner-otp/owner-otp.verifier.ts ATTEMPT_SCRIPT
const ATTEMPT_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 0 then return false end
local n = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
return {n, redis.call('HGET', KEYS[1], 'hash'), redis.call('HGET', KEYS[1], 'binding')}
`;
// apps/api/src/modules/recipients/recipient-check.gate.ts DELETE_IF_OURS
const DELETE_IF_OURS = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;
// apps/api/src/modules/notifications/watchdog.repository.ts REPLACE_WATCH_SCRIPT
const REPLACE_WATCH_SCRIPT = `
local cur = redis.call('GET', KEYS[1])
if ARGV[1] == '' then
  if cur then return 0 end
elseif (not cur) or ('=' .. cur) ~= ARGV[1] then
  return 0
end
if ARGV[2] == '' then
  redis.call('DEL', KEYS[1])
else
  redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
end
return 1
`;

describe('api keys', () => {
  it('wallet cache GET/SET/DEL', async () => {
    const key = walletCacheKey(uid('a'));
    expect(await api.set(key, '100', 'EX', 60)).toBe('OK');
    expect(await api.get(key)).toBe('100');
    expect(await api.del(key)).toBe(1);
  });

  it.each(['order', 'pay', 'topup', 'quote', 'rcpt', 'webapp'])(
    'rate limit rl:%s:* with the fixed-window EVAL',
    async (area) => {
      const key = `rl:${area}:${uid('r')}`;
      expect(await api.eval(HIT_SCRIPT, 1, key, '60')).toEqual([1, 60]);
      expect(await api.eval(HIT_SCRIPT, 1, key, '60')).toEqual([2, expect.any(Number)]);
    },
  );

  it('owner OTP: MULTI write, then the attempt EVAL', async () => {
    const key = `owner-otp:${uid('c')}`;
    await api.multi().hset(key, { hash: 'h', binding: 'b' }).pexpire(key, 60_000).exec();
    expect(await api.eval(ATTEMPT_SCRIPT, 1, key)).toEqual([1, 'h', 'b']);
  });

  it('recipient gate, recipient token, login contact, outbox chat gate, payment methods', async () => {
    const busy = `rcpt:busy:${uid('b')}`;
    expect(await api.set(busy, 'tok', 'PX', 5_000, 'NX')).toBe('OK');
    expect(await api.eval(DELETE_IF_OURS, 1, busy, 'tok')).toBe(1);
    expect(await api.set(`rcpt:${uid('t')}`, '{}', 'EX', 60)).toBe('OK');
    expect(await api.set(`tg:login-contact:${Date.now()}`, '1', 'EX', 60)).toBe('OK');
    expect(await api.set(`tg-outbox:chat:${Date.now()}`, '1', 'PX', 100, 'NX')).toBe('OK');
    expect(await api.set('payments:methods', '[]', 'EX', 60)).toBe('OK');
    expect(await api.get('payments:methods')).toBe('[]');
  });

  it('watchdog keys: last-seen SET and the queue-watch compare-and-replace EVAL', async () => {
    expect(await api.set('worker:watchdog:last-seen', '1')).toBe('OK');
    expect(await api.set('worker:watchdog:bankfeed-last-seen', '1')).toBe('OK');
    const watch = 'worker:watchdog:queue-watch';
    await api.del(watch);
    expect(await api.eval(REPLACE_WATCH_SCRIPT, 1, watch, '', 'v1', '60000')).toBe(1);
    expect(await api.eval(REPLACE_WATCH_SCRIPT, 1, watch, '=v1', '', '60000')).toBe(1);
    expect(await api.exists(watch)).toBe(0);
  });

  it('reads (never writes) the health keys of the other roles', async () => {
    await worker.set(WORKER_HEARTBEAT_KEY, 'w', 'PX', 5_000);
    await bankfeed.set(BANK_FEED_HEARTBEAT_KEY, '123', 'PX', 5_000);
    await bankfeed.set(BANKFEED_PROCESS_HEARTBEAT_KEY, 'p', 'PX', 5_000);
    expect(await api.exists(WORKER_HEARTBEAT_KEY)).toBe(1);
    expect(await api.get(BANK_FEED_HEARTBEAT_KEY)).toBe('123');
    expect(await api.get(BANKFEED_PROCESS_HEARTBEAT_KEY)).toBe('p');
    expect(await api.pttl(BANK_FEED_HEARTBEAT_KEY)).toBeGreaterThan(0);
  });

  // SA L-7 (round 4): the api reads these keys with GETRANGE 0..63 (apps/api infra/redis/bounded-read.ts)
  // and may size them with STRLEN; both are read commands its `%R~` patterns allow.
  it("reads the other roles' health keys bounded: GETRANGE and STRLEN", async () => {
    await bankfeed.set(BANK_FEED_HEARTBEAT_KEY, '1794824400000', 'PX', 5_000);
    await worker.set(FRAGMENT_HEALTH_KEY, 'ok', 'PX', 5_000);
    expect(await api.getrange(BANK_FEED_HEARTBEAT_KEY, 0, 63)).toBe('1794824400000');
    expect(await api.getrange(FRAGMENT_HEALTH_KEY, 0, 63)).toBe('ok');
    expect(await api.strlen(BANK_FEED_HEARTBEAT_KEY)).toBe(13);
    expect(await api.getrange(`${BANK_FEED_HEARTBEAT_KEY}-absent`, 0, 63)).toBe('');
  });

  // adapter:health:BUYPIN: the real publisher writes it as the worker, the api reads it bounded (the
  // admin catalog's route health, apps/api adapter-health.reader.ts) and can neither write nor delete it.
  it('the worker publishes adapter:health:BUYPIN; the api reads it with GETRANGE only', async () => {
    const key = adapterHealthKey('BUYPIN');
    const off = new BuypinHealth(null, new BuypinAlerts({ add: () => Promise.resolve({}) }), {
      BUYPIN: undefined,
    });
    const publisher = new AdapterHealthPublisher(service(worker), off, new Map(), {
      BUYPIN: undefined,
      FULFILLMENT_DRY_RUN: false,
    });
    await publisher.publish(1_794_824_400_000);
    const pttl = await worker.pttl(key);
    expect(pttl).toBeGreaterThan(0);
    expect(pttl).toBeLessThanOrEqual(ADAPTER_HEALTH_TTL_MS);
    const read = await api.getrange(key, 0, 63);
    expect(read).toBe('DOWN|OFF|off|1794824400000');
    expect(decodeAdapterHealth(read)).toMatchObject({ health: 'DOWN', reason: 'OFF' });
    await expectDenied(api.set(key, 'OK|-|live|1794824400000'), 'NOPERM');
    await expectDenied(api.del(key), 'NOPERM');
    await expectDenied(bankfeed.get(key), 'NOPERM');
    expect(await api.getrange(key, 0, 63)).toBe('DOWN|OFF|off|1794824400000');
    // The denials are the only ACL LOG entries (Redis may group the api's two into one); afterEach
    // wants the log empty, so they are cleared here.
    const denied = (await aclLog(ops)).map(
      (e) => `${String(e.username)} ${String(e.reason)} ${String(e.object)}`,
    );
    expect([...new Set(denied)].sort()).toEqual([`api key ${key}`, `bankfeed key ${key}`]);
    await resetAclLog(ops);
    await publisher.onModuleDestroy();
    await worker.del(key);
  });

  // P11-S6 rounds 5-6: the api's own notify marks (apps/api notifications/notify-api-keys.repository.ts),
  // exactly as it writes them: SET NX ... GET for the first infra failure of a worker-queue job, SET NX
  // GET of the job id for a late critical alert, and the hourly set of row-less job ids in one EVAL
  // (SISMEMBER, SCARD, SADD, EXPIRE). The other roles are denied by the owners matrix (api-only).
  it('writes its notify marks under notify:*: SET NX EX GET and the row-less cap script', async () => {
    const defer = `notify:defer:notify-bankfeed:${uid('d')}`;
    expect(await api.set(defer, '1794824400000', 'EX', 176_400, 'NX', 'GET')).toBeNull();
    expect(await api.set(defer, '1794824499999', 'EX', 176_400, 'NX', 'GET')).toBe('1794824400000');
    const stale = `notify:stale:bankfeed:listenerStopped:${uid('h')}`;
    expect(await api.set(stale, 'job-a', 'EX', 7_200, 'NX', 'GET')).toBeNull();
    expect(await api.set(stale, 'job-b', 'EX', 7_200, 'NX', 'GET')).toBe('job-a');
    expect(await api.pttl(defer)).toBeGreaterThan(0);
    const cap = `notify:cap:bankfeed:listenerDown:${uid('c')}`;
    const script = [
      "if redis.call('SISMEMBER', KEYS[1], ARGV[1]) == 1 then return 1 end",
      "if redis.call('SCARD', KEYS[1]) < tonumber(ARGV[2]) then",
      "  redis.call('SADD', KEYS[1], ARGV[1])",
      "  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3]))",
      '  return 1',
      'end',
      'return 0',
    ].join('\n');
    expect(await api.eval(script, 1, cap, 'job-a', '1', '7200')).toBe(1);
    expect(await api.eval(script, 1, cap, 'job-a', '1', '7200')).toBe(1);
    expect(await api.eval(script, 1, cap, 'job-b', '1', '7200')).toBe(0);
    expect(await api.pttl(cap)).toBeGreaterThan(0);
    await api.del(defer, stale, cap);
  });
});

// CR #5: the role users may not run SCRIPT (LOAD/EXISTS/FLUSH) or SELECT, so this proves ioredis does
// not need them: a script the server has never seen runs as EVALSHA, gets NOSCRIPT, falls back to EVAL
// (which caches it), and the next call is a plain EVALSHA. The test server is new on every run, so the
// first call really misses. afterEach asserts an empty ACL LOG; BullMQ's own scripts take the same path
// in redis-acl-queues.roles-spec.ts.
describe.each([
  ['api', 'rl:acl-script'],
  ['worker', 'lock:order:acl-script'],
  ['bankfeed', 'bankfeed:acl-script'],
] as const)('%s runs a never-loaded script without SCRIPT LOAD or SELECT', (user, prefix) => {
  it('defineCommand: EVALSHA → NOSCRIPT → EVAL, then EVALSHA', async () => {
    const redis = user === 'api' ? api : user === 'worker' ? worker : bankfeed;
    const key = `${prefix}:${uid('s')}`;
    // A unique body, so its SHA is in no script cache yet.
    const lua = `redis.call('SET', KEYS[1], ARGV[1], 'PX', 5000) return '${uid('lua')}'`;
    const name = `aclFresh${user}`;
    redis.defineCommand(name, { numberOfKeys: 1, lua });
    const run: unknown = Reflect.get(redis, name);
    if (typeof run !== 'function') throw new Error('defineCommand added no method');
    const call = (): Promise<unknown> =>
      (run as (k: string, v: string) => Promise<unknown>).call(redis, key, 'v');
    const first = await call();
    expect(await call()).toBe(first);
    expect(await redis.get(key)).toBe('v');
  });
});
