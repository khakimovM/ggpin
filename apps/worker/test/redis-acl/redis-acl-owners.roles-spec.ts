// P11-S6 SA L-3: the key-owner map (packages/shared/src/redis-key-owners.ts) as a matrix on the real
// Redis. For every prefix and every role user: `rw` reads and writes, `r` reads but cannot write,
// `del` can only DEL, no access can neither read nor write. The exact ACL tokens are checked without
// Redis in redis-key-owners.test.ts; this suite proves Redis enforces what the tokens say.
import type { Redis } from 'ioredis';
import {
  QUEUE_PROCESSES,
  REDIS_KEY_OWNERS,
  type QueueProcess,
  type RedisKeyAccess,
} from '@repo/shared';
import {
  USER_OF_PROCESS,
  aclLog,
  client,
  closeClients,
  describeLog,
  expectDenied,
  resetAclLog,
  type RoleUser,
} from './acl-client';

let ops: Redis;
const roles = new Map<RoleUser, Redis>();
beforeAll(() => {
  ops = client('ops');
  for (const process of QUEUE_PROCESSES) {
    roles.set(USER_OF_PROCESS[process], client(USER_OF_PROCESS[process]));
  }
});
afterAll(async () => {
  await closeClients();
});
beforeEach(async () => {
  await resetAclLog(ops);
});

function role(user: RoleUser): Redis {
  const redis = roles.get(user);
  if (!redis) throw new Error(`no client for ${user}`);
  return redis;
}

/** A writer of the pattern, used to seed a value before a read-only or DEL-only check. */
function writerOf(access: Readonly<Partial<Record<QueueProcess, RedisKeyAccess>>>): Redis {
  const process = QUEUE_PROCESSES.find((p) => access[p] === 'rw');
  if (process === undefined) throw new Error('a key pattern without a writer');
  return role(USER_OF_PROCESS[process]);
}

type Cell = readonly [
  user: RoleUser,
  pattern: string,
  sample: string,
  access: RedisKeyAccess | 'none',
];
const CELLS: readonly Cell[] = REDIS_KEY_OWNERS.flatMap((owner) =>
  QUEUE_PROCESSES.map((process): Cell => [
    USER_OF_PROCESS[process],
    owner.pattern,
    owner.sample,
    owner.access[process] ?? 'none',
  ]),
);

const accessOf = (pattern: string): Readonly<Partial<Record<QueueProcess, RedisKeyAccess>>> => {
  const owner = REDIS_KEY_OWNERS.find((o) => o.pattern === pattern);
  if (!owner) throw new Error(`no owner entry for ${pattern}`);
  return owner.access;
};

// The cells the review named (SA L-3) stay in the map: dropping one would silently drop its check.
describe('the map keeps the denials the review asked for', () => {
  const none = (user: RoleUser, pattern: string): boolean =>
    CELLS.some(([u, p, , a]) => u === user && p === pattern && a === 'none');
  it.each([
    ['bankfeed', 'worker:heartbeat'],
    ['bankfeed', 'fragment:health'],
    ['bankfeed', 'fulfill:abandoned:*'],
    ['bankfeed', 'adapter:health:*'],
    ['bankfeed', 'fixed-price:below:*'],
    ['api', 'fixed-price:below:*'],
    ...(['worker', 'bankfeed'] as const).flatMap((user) =>
      [
        'owner-otp:*',
        'admin-otp:*',
        'admin-otp-daily:*',
        'adm:login-origin:*',
        'adm:login-fail:*',
        'adm:login-cleanup',
        'adm:session-ip:*',
        'adm:alert:*',
        'adm:log:*',
        'adm:dash:*',
        'tg:login-contact:*',
        'rcpt:*',
        'rl:*',
        'tg-outbox:chat:*',
        'payments:methods',
      ].map((pattern) => [user, pattern] as const),
    ),
  ] as const)('%s has no access to %s', (user, pattern) => {
    expect(none(user, pattern)).toBe(true);
  });
});

describe.each(CELLS)('%s on %s (%s): %s', (user, pattern, sample, access) => {
  const redis = (): Redis => role(user);

  if (access === 'none') {
    it('GET, SET, DEL and a Lua GET are NOPERM, and ACL LOG names the key', async () => {
      await writerOf(accessOf(pattern)).set(sample, 'owner', 'PX', 10_000);
      await expectDenied(redis().get(sample), 'NOPERM');
      await expectDenied(redis().set(sample, 'x', 'PX', 1_000), 'NOPERM');
      await expectDenied(redis().del(sample), 'NOPERM');
      await expectDenied(redis().eval("return redis.call('GET', KEYS[1])", 1, sample), 'NOPERM');
      expect(await writerOf(accessOf(pattern)).get(sample)).toBe('owner');
      await writerOf(accessOf(pattern)).del(sample);
      expect(await aclLog(ops)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ username: user, reason: 'key', object: sample }),
        ]),
      );
    });
  }

  if (access === 'r') {
    it('GET and PTTL pass; SET, DEL and PEXPIRE are NOPERM', async () => {
      await writerOf(accessOf(pattern)).set(sample, 'owner', 'PX', 10_000);
      expect(await redis().get(sample)).toBe('owner');
      expect(await redis().pttl(sample)).toBeGreaterThan(0);
      await resetAclLog(ops);
      await expectDenied(redis().set(sample, 'fake'), 'NOPERM');
      await expectDenied(redis().del(sample), 'NOPERM');
      await expectDenied(redis().pexpire(sample, 1), 'NOPERM');
      expect(await redis().get(sample)).toBe('owner');
      await writerOf(accessOf(pattern)).del(sample);
    });
  }

  if (access === 'del') {
    it('only DEL passes: GET and SET are NOPERM', async () => {
      await writerOf(accessOf(pattern)).set(sample, 'owner', 'PX', 10_000);
      await expectDenied(redis().get(sample), 'NOPERM');
      await expectDenied(redis().set(sample, 'fake'), 'NOPERM');
      expect(await redis().del(sample)).toBe(1);
    });
  }

  if (access === 'rw') {
    it('SET, GET, PTTL and DEL pass with an empty ACL LOG', async () => {
      expect(await redis().set(sample, 'mine', 'PX', 10_000)).toBe('OK');
      expect(await redis().get(sample)).toBe('mine');
      expect(await redis().pttl(sample)).toBeGreaterThan(0);
      expect(await redis().del(sample)).toBe(1);
      expect(describeLog(await aclLog(ops))).toEqual([]);
    });
  }
});
