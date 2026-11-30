// Connections to the role-test Redis that run-redis-acl.mjs starts (P11-S6-B2). Every user logs in
// with the fake password the runner hashed into the ACL file: `<user>-pw-secret`.
import { connect } from 'node:net';
import { Redis, type RedisOptions } from 'ioredis';
import { REDIS_ACL_USER_OF_PROCESS, type QueueProcess } from '@repo/shared';

/** The ACL users of the three processes (deploy/COMPOSE.md "Redis users"). */
export type RoleUser = 'api' | 'worker' | 'bankfeed';
/** `conftest` exists only on the test server (run-redis-acl.mjs): CONFIG GET, nothing else. */
export type AclUser = RoleUser | 'ops' | 'healthcheck' | 'conftest';
export const ROLE_USERS: readonly RoleUser[] = ['api', 'worker', 'bankfeed'];

/** Which ACL user each queue process logs in as (fulfillment is the `worker` user). */
export const USER_OF_PROCESS: Readonly<Record<QueueProcess, RoleUser>> = REDIS_ACL_USER_OF_PROCESS;

export function endpoint(): { host: string; port: number } {
  const host = process.env.REDIS_ACL_HOST;
  const port = Number(process.env.REDIS_ACL_PORT);
  if (!host || !Number.isInteger(port) || port <= 0) {
    throw new Error(
      'REDIS_ACL_HOST/PORT unset: run these suites with `npm run test:roles -w worker`',
    );
  }
  return { host, port };
}

export function testPassword(user: string): string {
  return `${user}-pw-secret`;
}

/** ioredis options of a user; role users keep the apps' defaults (CLIENT SETINFO, ready check). */
export function connectionOf(user: AclUser, extra: RedisOptions = {}): RedisOptions {
  // ops, healthcheck and conftest may run nothing but their few commands: no INFO ready check, no
  // SETINFO.
  const minimal: RedisOptions =
    user === 'ops' || user === 'healthcheck' || user === 'conftest'
      ? { enableReadyCheck: false, disableClientInfo: true }
      : {};
  return { ...endpoint(), username: user, password: testPassword(user), ...minimal, ...extra };
}

const opened: Redis[] = [];

/** A plain client with the apps' RedisService options (one retry round, no reconnect loop). */
export function client(user: AclUser): Redis {
  const redis = new Redis(
    connectionOf(user, { maxRetriesPerRequest: 1, retryStrategy: () => null }),
  );
  redis.on('error', () => undefined);
  opened.push(redis);
  return redis;
}

export async function closeClients(): Promise<void> {
  const all = opened.splice(0);
  await Promise.all(all.map((redis) => redis.quit().catch(() => redis.disconnect())));
}

/** Expects a rejection whose Redis error code is `code`; returns the message for further checks. */
export async function expectDenied(
  call: Promise<unknown>,
  code: 'NOPERM' | 'NOAUTH' | 'WRONGPASS',
): Promise<string> {
  const error: unknown = await call.then(
    (value) => new Error(`expected ${code}, the command succeeded with ${JSON.stringify(value)}`),
    (e: unknown) => e,
  );
  const message = error instanceof Error ? error.message : String(error);
  expect(message).toMatch(new RegExp(`^${code} `));
  return message;
}

/**
 * A command a Lua script runs (redis.call) on a key outside the user's patterns. Redis 7.4 does
 * not answer NOPERM here but this ERR (checked on the real server); ACL LOG records it with
 * context=lua, which the callers assert separately.
 */
export async function expectDeniedInScript(call: Promise<unknown>): Promise<string> {
  const error: unknown = await call.then(
    (value) => new Error(`expected an ACL failure, the script returned ${JSON.stringify(value)}`),
    (e: unknown) => e,
  );
  const message = error instanceof Error ? error.message : String(error);
  expect(message).toMatch(/^ERR ACL failure in script: No permissions to access a key /);
  return message;
}

export type AclLogEntry = Readonly<Record<string, string | number>>;

/** `ACL LOG 128` (acllog-max-len in redis.conf) read by `ops`, as objects. */
export async function aclLog(ops: Redis): Promise<AclLogEntry[]> {
  const raw: unknown = await ops.call('ACL', 'LOG', '128');
  if (!Array.isArray(raw)) throw new Error('ACL LOG returned a non-array');
  return raw.map((entry: unknown) => {
    if (!Array.isArray(entry)) throw new Error('ACL LOG entry is not an array');
    const fields: Record<string, string | number> = {};
    for (let i = 0; i + 1 < entry.length; i += 2) {
      const value: unknown = entry[i + 1];
      fields[String(entry[i])] = typeof value === 'number' ? value : String(value);
    }
    return fields;
  });
}

export async function resetAclLog(ops: Redis): Promise<void> {
  expect(await ops.call('ACL', 'LOG', 'RESET')).toBe('OK');
}

/** Short summary of denials for an assertion message (no values, only who/what/where). */
export function describeLog(entries: readonly AclLogEntry[]): string[] {
  return entries.map((e) => `${e.username} ${e.context}/${e.reason} ${e.object}`);
}

/**
 * Sends one command on a fresh raw socket WITHOUT logging in and returns the first reply line:
 * the only way to see what an unauthenticated client gets (ioredis would AUTH or ready-check).
 */
export async function rawCommand(...args: string[]): Promise<string> {
  const [reply] = await rawExchange(resp(args), 1);
  if (reply === undefined) throw new Error('no reply');
  return reply;
}

/** RESP encoding of one command. */
export function resp(args: readonly string[]): string {
  return `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join('')}`;
}

/**
 * Writes `wire` as is on a fresh socket and returns the first `lines` reply lines (single-line
 * replies only: +OK / -ERR ...). Lets a test send a bare bulk header without its payload.
 */
export function rawExchange(wire: string, lines: number): Promise<string[]> {
  const { host, port } = endpoint();
  return new Promise((resolve, reject) => {
    const socket = connect(port, host, () => socket.write(wire));
    let buffer = '';
    socket.setTimeout(5_000, () => socket.destroy(new Error('raw command timeout')));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const got = buffer.split('\r\n').slice(0, -1);
      if (got.length >= lines) {
        socket.destroy();
        resolve(got.slice(0, lines));
      }
    });
    socket.on('error', reject);
  });
}
