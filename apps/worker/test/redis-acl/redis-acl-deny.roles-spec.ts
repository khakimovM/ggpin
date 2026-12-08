// P11-S6-B2 negative suite, keys and queues (plan §8.2 R1–R8, R10): each refusal is the exact Redis
// error (NOPERM), nothing is written, and ACL LOG names the user, the key and where (toplevel/lua).
import type { Redis } from 'ioredis';
import { QUEUE_NAMES, QUEUE_PROCESSES, QUEUES, queuesOfProcess } from '@repo/shared';
import {
  USER_OF_PROCESS,
  aclLog,
  client,
  closeClients,
  expectDenied,
  expectDeniedInScript,
  resetAclLog,
  type AclLogEntry,
} from './acl-client';
import { closeBull, jobId, queueAs } from './bull-roles';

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
  await closeBull();
});

async function expectLogged(entry: Partial<AclLogEntry>): Promise<void> {
  expect(await aclLog(ops)).toEqual(expect.arrayContaining([expect.objectContaining(entry)]));
}

describe('R1 bankfeed cannot enqueue fulfill-order (BullMQ)', () => {
  // BullMQ passes the queue keys in KEYS, so the EVALSHA itself is refused (context=toplevel,
  // cmd=evalsha) before the script runs; the undeclared-key case (context=lua) is R2.
  it('Queue.add is NOPERM on the BullMQ script call and no job exists', async () => {
    const id = jobId('r1');
    await expectDenied(
      queueAs(QUEUES.FULFILL_ORDER, 'bankfeed').add('fulfill', { orderId: id }, { jobId: id }),
      'NOPERM',
    );
    expect(await queueAs(QUEUES.FULFILL_ORDER, 'worker').getJob(id)).toBeUndefined();
    await expectLogged({
      username: 'bankfeed',
      reason: 'key',
      context: 'toplevel',
      object: 'bull:fulfill-order:wait',
    });
    const [entry] = (await aclLog(ops)).filter((e) => e.object === 'bull:fulfill-order:wait');
    expect(String(entry?.['client-info'])).toMatch(/ cmd=eval(sha)? /);
    await expectLogged({ username: 'bankfeed', reason: 'key', object: 'bull:fulfill-order:meta' });
  });
});

describe('R2 bankfeed raw writes to fulfill-order', () => {
  it('LPUSH on the wait list is NOPERM (toplevel)', async () => {
    await expectDenied(bankfeed.lpush('bull:fulfill-order:wait', 'x'), 'NOPERM');
    await expectLogged({
      username: 'bankfeed',
      context: 'toplevel',
      reason: 'key',
      object: 'bull:fulfill-order:wait',
    });
  });

  it('EVAL on an undeclared key is NOPERM, logged with context=lua', async () => {
    const script = "return redis.call('SET','bull:fulfill-order:x','1')";
    await expectDeniedInScript(bankfeed.eval(script, 0));
    await expectLogged({
      username: 'bankfeed',
      context: 'lua',
      reason: 'key',
      object: 'bull:fulfill-order:x',
    });
    expect(await worker.get('bull:fulfill-order:x')).toBeNull();
  });

  it('EVAL with the key declared in KEYS is NOPERM before the script runs', async () => {
    const script = "return redis.call('SET', KEYS[1], '1')";
    await expectDenied(bankfeed.eval(script, 1, 'bull:fulfill-order:x'), 'NOPERM');
    await expectLogged({
      username: 'bankfeed',
      context: 'toplevel',
      object: 'bull:fulfill-order:x',
    });
  });
});

describe('R3 worker cannot touch bankfeed:*', () => {
  it.each(['bankfeed:heartbeat', 'bankfeed:process-heartbeat'])('SET %s is NOPERM', async (key) => {
    await expectDenied(worker.set(key, '1'), 'NOPERM');
    await expectLogged({ username: 'worker', reason: 'key', object: key });
  });

  it('GET bankfeed:heartbeat is NOPERM, and so is a Lua SET of it', async () => {
    await expectDenied(worker.get('bankfeed:heartbeat'), 'NOPERM');
    await expectDeniedInScript(worker.eval("return redis.call('SET','bankfeed:heartbeat','1')", 0));
    await expectLogged({ username: 'worker', context: 'lua', object: 'bankfeed:heartbeat' });
  });
});

describe('R4 api reads bankfeed:* but never writes it', () => {
  it('SET / DEL / Lua SET are NOPERM; GET / EXISTS / PTTL pass and see the real value', async () => {
    await bankfeed.set('bankfeed:heartbeat', '42', 'PX', 10_000);
    await bankfeed.set('bankfeed:process-heartbeat', 'p', 'PX', 10_000);
    await expectDenied(api.set('bankfeed:heartbeat', '1'), 'NOPERM');
    await expectDenied(api.del('bankfeed:process-heartbeat'), 'NOPERM');
    await expectDenied(api.pexpire('bankfeed:heartbeat', 1), 'NOPERM');
    await expectDeniedInScript(api.eval("return redis.call('SET','bankfeed:heartbeat','1')", 0));
    expect(await api.get('bankfeed:heartbeat')).toBe('42');
    expect(await api.exists('bankfeed:process-heartbeat')).toBe(1);
    expect(await api.pttl('bankfeed:heartbeat')).toBeGreaterThan(0);
    await expectLogged({ username: 'api', reason: 'key', object: 'bankfeed:heartbeat' });
  });

  it('worker:heartbeat and fragment:health are read-only for the api too', async () => {
    await expectDenied(api.set('worker:heartbeat', '1'), 'NOPERM');
    await expectDenied(api.del('worker:heartbeat'), 'NOPERM');
    await expectDenied(api.set('fragment:health', 'ok'), 'NOPERM');
  });
});

describe('R5 only the api writes worker:watchdog:*', () => {
  it.each([
    ['worker', 'worker:watchdog:last-seen'],
    ['worker', 'worker:watchdog:queue-watch'],
    ['bankfeed', 'worker:watchdog:last-seen'],
    ['bankfeed', 'worker:watchdog:bankfeed-last-seen'],
  ] as const)('%s SET %s is NOPERM (and GET too)', async (user, key) => {
    const redis = user === 'worker' ? worker : bankfeed;
    await expectDenied(redis.set(key, '1'), 'NOPERM');
    await expectDenied(redis.get(key), 'NOPERM');
    await expectLogged({ username: user, reason: 'key', object: key });
  });
});

describe('R6 a role cannot use another role’s queues', () => {
  it('worker cannot add to bank-message, bankfeed cannot add to price-sync', async () => {
    await expectDenied(
      queueAs(QUEUES.BANK_MESSAGE, 'worker').add('m', {}, { jobId: jobId('r6a') }),
      'NOPERM',
    );
    await expectDenied(
      queueAs(QUEUES.PRICE_SYNC, 'bankfeed').add('p', {}, { jobId: jobId('r6b') }),
      'NOPERM',
    );
    await expectLogged({ username: 'worker', object: 'bull:bank-message:meta' });
    await expectLogged({ username: 'bankfeed', object: 'bull:price-sync:meta' });
  });

  // Q2 = B: a compromised worker role must not silence the api's own alerts (workerDown, ...).
  it('worker roles cannot drain, obliterate or read the api’s notify queue or each other’s', async () => {
    const alertId = jobId('alert');
    await queueAs(QUEUES.NOTIFY, 'api').add('alert', {}, { jobId: alertId, delay: 60_000 });
    for (const [user, name] of [
      ['worker', QUEUES.NOTIFY],
      ['worker', QUEUES.NOTIFY_BANKFEED],
      ['bankfeed', QUEUES.NOTIFY],
      ['bankfeed', QUEUES.NOTIFY_FULFILLMENT],
    ] as const) {
      const foreign = queueAs(name, user);
      await expectDenied(foreign.drain(true), 'NOPERM');
      await expectDenied(foreign.obliterate({ force: true }), 'NOPERM');
      await expectDenied(foreign.getJob(alertId), 'NOPERM');
    }
    const kept = await queueAs(QUEUES.NOTIFY, 'api').getJob(alertId);
    expect(kept?.id).toBe(alertId);
    await kept?.remove();
  });
});

// Map ↔ ACL drift, the deny direction: every queue outside a process's QUEUES_BY_PROCESS entry is
// refused to that process's user (its positive twin is redis-acl-queues.roles-spec.ts).
describe.each(QUEUE_PROCESSES)(
  'process %s is refused every queue outside its map entry',
  (process) => {
    const foreign = QUEUE_NAMES.filter((q) => !queuesOfProcess(process).includes(q));
    it.each(foreign)('add to %s is NOPERM', async (name) => {
      const user = USER_OF_PROCESS[process];
      await expectDenied(queueAs(name, user).add('x', {}, { jobId: jobId('foreign') }), 'NOPERM');
      await expectLogged({ username: user, reason: 'key', object: `bull:${name}:meta` });
    });
  },
);

describe('R7 worker roles may only DEL wallet:*', () => {
  it.each(['worker', 'bankfeed'] as const)(
    '%s: SET/GET/GETDEL/UNLINK/EXPIRE/Lua are NOPERM, DEL works',
    async (user) => {
      const redis = user === 'worker' ? worker : bankfeed;
      const key = `wallet:acl${user}${Date.now()}`;
      await api.set(key, '500', 'EX', 60);
      await expectDenied(redis.set(key, '999'), 'NOPERM');
      await expectDenied(redis.get(key), 'NOPERM');
      await expectDenied(redis.getdel(key), 'NOPERM');
      await expectDenied(redis.unlink(key), 'NOPERM');
      await expectDenied(redis.expire(key, 1), 'NOPERM');
      await expectDeniedInScript(redis.eval(`return redis.call('SET','${key}','999')`, 0));
      expect(await api.get(key)).toBe('500');
      expect(await redis.del(key)).toBe(1);
      expect(await api.get(key)).toBeNull();
      await expectLogged({ username: user, reason: 'key', object: key });
    },
  );
});

describe('R8 SCAN only for the worker', () => {
  it.each(['api', 'bankfeed'] as const)('%s SCAN is NOPERM', async (user) => {
    await expectDenied((user === 'api' ? api : bankfeed).scan('0'), 'NOPERM');
    await expectLogged({ username: user, reason: 'command', object: 'scan' });
  });

  it('worker SCAN MATCH lock:order:* passes', async () => {
    await worker.set(`lock:order:acl${Date.now()}`, 't', 'PX', 5_000);
    const [, keys] = await worker.scan('0', 'MATCH', 'lock:order:*', 'COUNT', 1_000);
    expect(keys.length).toBeGreaterThan(0);
  });
});

describe('R10 locks belong to their role', () => {
  it.each([
    ['api', 'lock:order:1'],
    ['api', 'lock:ton-wallet'],
    ['api', 'lock:bank-feed'],
    ['api', 'fulfill:abandoned:1'],
    // D-87 (5): the fixed-price watch's below marks are the fulfillment role's alone.
    ['api', 'fixed-price:below:1'],
    ['bankfeed', 'fixed-price:below:1'],
    ['worker', 'lock:bank-feed'],
    ['bankfeed', 'lock:order:1'],
    ['bankfeed', 'lock:ton-wallet'],
  ] as const)('%s SET %s is NOPERM', async (user, key) => {
    const redis = user === 'api' ? api : user === 'worker' ? worker : bankfeed;
    await expectDenied(redis.set(key, 't', 'PX', 1_000, 'NX'), 'NOPERM');
    await expectLogged({ username: user, reason: 'key', object: key });
  });
});
