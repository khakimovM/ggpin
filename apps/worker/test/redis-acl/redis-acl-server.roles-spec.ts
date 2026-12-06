// P11-S6-B2 negative suite, server-wide commands and the non-role users (plan §8.2 R9, R11):
// whole-keyspace, server, scripting and pub/sub commands are refused to every role; `default` is
// off (NOAUTH / WRONGPASS), `healthcheck` may only PING, `ops` may only ACL DRYRUN and ACL LOG.
import type { Redis } from 'ioredis';
import {
  ROLE_USERS,
  aclLog,
  client,
  closeClients,
  expectDenied,
  rawCommand,
  rawExchange,
  resetAclLog,
  resp,
  testPassword,
  type RoleUser,
} from './acl-client';

let ops: Redis;
const roles = new Map<RoleUser, Redis>();
beforeAll(() => {
  ops = client('ops');
  for (const user of ROLE_USERS) roles.set(user, client(user));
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

// Run for real: each is refused before it does anything.
const REFUSED: readonly (readonly string[])[] = [
  ['KEYS', '*'],
  ['RANDOMKEY'],
  ['FLUSHALL'],
  ['FLUSHDB'],
  ['CONFIG', 'GET', '*'],
  ['CONFIG', 'SET', 'maxmemory', '1'],
  ['FUNCTION', 'LOAD', "#!lua name=acl\nredis.register_function('f', function() return 1 end)"],
  ['FUNCTION', 'FLUSH'],
  ['FCALL', 'f', '0'],
  ['FCALL_RO', 'f', '0'],
  ['SCRIPT', 'FLUSH'],
  ['SCRIPT', 'KILL'],
  // SA L-1: the Lua debugger. NO only switches debugging off, so it is safe to run for real.
  ['SCRIPT', 'DEBUG', 'NO'],
  // CR #5: no script outlives a call; ioredis/BullMQ use EVALSHA → EVAL (redis-acl-keys.roles-spec.ts).
  ['SCRIPT', 'LOAD', 'return 1'],
  ['SCRIPT', 'EXISTS', 'e0e1f9fabfc9d4800c877a703b823ac0578ff8db'],
  // CR #5: no other database (redis.conf databases 1 as well), no way to park a key outside DB 0.
  ['SELECT', '0'],
  ['SELECT', '1'],
  ['MOVE', 'wallet:1', '1'],
  ['COPY', 'wallet:1', 'wallet:2', 'DB', '1'],
  ['COPY', 'wallet:1', 'wallet:2'],
  // Server introspection and replication/cluster commands no code calls.
  ['DBSIZE'],
  ['MEMORY', 'STATS'],
  ['MEMORY', 'USAGE', 'wallet:1'],
  ['MEMORY', 'DOCTOR'],
  ['MEMORY', 'MALLOC-STATS'],
  ['MEMORY', 'PURGE'],
  ['OBJECT', 'ENCODING', 'wallet:1'],
  ['LOLWUT'],
  ['COMMAND'],
  ['COMMAND', 'COUNT'],
  ['CLUSTER', 'INFO'],
  ['WAIT', '0', '0'],
  ['WAITAOF', '0', '0', '0'],
  ['PUBLISH', 'c', 'm'],
  ['SPUBLISH', 'c', 'm'],
  ['SORT', 'wallet:1'],
  ['CLIENT', 'LIST'],
  ['CLIENT', 'KILL', 'ID', '1'],
  ['CLIENT', 'TRACKING', 'on'],
  ['ACL', 'LIST'],
  ['ACL', 'LOG'],
  ['ACL', 'SETUSER', 'intruder', 'on'],
];
// Checked with ACL DRYRUN only: if one of these were ever allowed, running it would take the
// test server down or block the connection.
const DRYRUN_ONLY: readonly (readonly string[])[] = [
  ['SHUTDOWN'],
  ['DEBUG', 'SLEEP', '0'],
  // SYNC debugging blocks the whole server for the session (SA L-1).
  ['SCRIPT', 'DEBUG', 'SYNC'],
  ['SCRIPT', 'DEBUG', 'YES'],
  ['MONITOR'],
  ['BGSAVE'],
  ['SWAPDB', '0', '1'],
  ['REPLICAOF', 'host', '6379'],
  ['MIGRATE', 'host', '6379', 'k', '0', '1'],
  ['ACL', 'LOAD'],
];

describe.each(ROLE_USERS)('R9 %s: server-wide commands', (user) => {
  it.each(REFUSED.map((cmd) => [cmd.join(' ').slice(0, 40), cmd] as const))(
    '%s is NOPERM',
    async (_label, [name, ...args]) => {
      if (name === undefined) throw new Error('empty command');
      await expectDenied(role(user).call(name, ...args), 'NOPERM');
    },
  );

  it.each(DRYRUN_ONLY.map((cmd) => [cmd.join(' '), cmd] as const))(
    'ACL DRYRUN %s is refused',
    async (_label, cmd) => {
      const answer = await ops.call('ACL', 'DRYRUN', user, ...cmd);
      expect(answer).toMatch(/has no permissions to run/);
    },
  );

  it('TIME, PING and ECHO still pass (a script and the recipient sweeper read TIME)', async () => {
    const [seconds] = await role(user).time();
    expect(Number(seconds)).toBeGreaterThan(0);
    expect(await role(user).ping()).toBe('PONG');
    expect(await role(user).echo('x')).toBe('x');
  });

  it('SUBSCRIBE and PSUBSCRIBE are NOPERM (no channels at all)', async () => {
    const sub = client(user);
    await expectDenied(sub.subscribe('c'), 'NOPERM');
    await expectDenied(sub.psubscribe('*'), 'NOPERM');
    sub.disconnect();
  });

  it('every refusal above is in ACL LOG as reason=command', async () => {
    await expectDenied(role(user).call('FLUSHALL'), 'NOPERM');
    expect(await aclLog(ops)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ username: user, reason: 'command', object: 'flushall' }),
      ]),
    );
  });
});

describe('R11 the default user is off', () => {
  it('a client that does not log in gets NOAUTH for any command', async () => {
    expect(await rawCommand('PING')).toMatch(/^-NOAUTH /);
    expect(await rawCommand('GET', 'wallet:1')).toMatch(/^-NOAUTH /);
    expect(await rawCommand('HELLO', '3')).toMatch(/^-NOAUTH /);
  });

  it('logging in as default, or with a wrong password, is WRONGPASS and logged as auth', async () => {
    expect(await rawCommand('AUTH', 'anything')).toMatch(/^-WRONGPASS /);
    expect(await rawCommand('AUTH', 'default', 'anything')).toMatch(/^-WRONGPASS /);
    expect(await rawCommand('AUTH', 'api', `${testPassword('api')}-wrong`)).toMatch(/^-WRONGPASS /);
    expect(await rawCommand('HELLO', '3', 'AUTH', 'worker', 'nope')).toMatch(/^-WRONGPASS /);
    expect(await aclLog(ops)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ username: 'default', reason: 'auth' }),
        expect.objectContaining({ username: 'api', reason: 'auth' }),
      ]),
    );
  });

  it('the right password does log in (the refusals above are about the password)', async () => {
    expect(await rawCommand('AUTH', 'api', testPassword('api'))).toBe('+OK');
  });
});

describe('healthcheck may only PING', () => {
  it('PING passes; GET, SET, INFO, CLIENT SETNAME are NOPERM', async () => {
    const health = client('healthcheck');
    expect(await health.ping()).toBe('PONG');
    await expectDenied(health.get('wallet:1'), 'NOPERM');
    await expectDenied(health.set('wallet:1', '1'), 'NOPERM');
    await expectDenied(health.call('INFO'), 'NOPERM');
    await expectDenied(health.call('CLIENT', 'SETNAME', 'x'), 'NOPERM');
  });
});

describe('ops may only ACL DRYRUN and ACL LOG', () => {
  it('ACL DRYRUN answers for a role and ACL LOG reads', async () => {
    expect(await ops.call('ACL', 'DRYRUN', 'api', 'GET', 'wallet:1')).toBe('OK');
    expect(await ops.call('ACL', 'DRYRUN', 'bankfeed', 'GET', 'wallet:1')).toMatch(
      /no permissions to access the 'wallet:1' key/,
    );
    expect(Array.isArray(await ops.call('ACL', 'LOG', '1'))).toBe(true);
  });

  it.each([
    ['PING'],
    ['INFO'],
    ['GET', 'wallet:1'],
    ['SET', 'wallet:1', '1'],
    ['KEYS', '*'],
    ['CONFIG', 'GET', '*'],
    ['ACL', 'LIST'],
    ['ACL', 'GETUSER', 'api'],
    ['ACL', 'SETUSER', 'api', 'allkeys'],
    ['ACL', 'DELUSER', 'api'],
    ['ACL', 'SAVE'],
    ['ACL', 'LOAD'],
    ['ACL', 'WHOAMI'],
  ])('%s … is NOPERM', async (name, ...args) => {
    await expectDenied(ops.call(name, ...args), 'NOPERM');
  });
});

// SA L-1: redis.conf `proto-max-bulk-len 8mb` (8 * 1024 * 1024 bytes; Redis refuses only a longer
// bulk). A refused bulk is a protocol error: Redis answers it and closes that connection. It guards
// against an accidental huge value, not a compromised role (deploy/COMPOSE.md "Redis users").
describe('proto-max-bulk-len 8mb', () => {
  const LIMIT = 8 * 1024 * 1024;

  it('a value of exactly 8 MiB is stored', async () => {
    const redis = client('api');
    const key = `rl:acl-bulk-${process.pid}`;
    expect(await redis.set(key, 'x'.repeat(LIMIT), 'EX', 60)).toBe('OK');
    expect(await redis.strlen(key)).toBe(LIMIT);
    expect(await redis.del(key)).toBe(1);
  });

  it('one byte more is refused and nothing is stored', async () => {
    // Raw socket: Redis refuses at the length header and closes the connection, which can beat
    // ioredis to the reply. Logged in first: before AUTH Redis caps every bulk at 16 KiB anyway.
    const key = `rl:acl-bulk-over-${process.pid}`;
    const login = resp(['AUTH', 'api', testPassword('api')]);
    const header = `*3\r\n$3\r\nSET\r\n$${Buffer.byteLength(key)}\r\n${key}\r\n$${LIMIT + 1}\r\n`;
    const [auth, answer] = await rawExchange(login + header, 2);
    expect(auth).toBe('+OK');
    expect(answer).toMatch(/^-ERR Protocol error: invalid bulk length/);
    expect(await client('api').exists(key)).toBe(0);
  });
});
