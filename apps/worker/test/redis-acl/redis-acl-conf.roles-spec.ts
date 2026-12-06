// P11-S6 CR #5 / CR #6 / SA L-4: the limits deploy/redis/redis.conf sets are the ones the server runs
// with. Read through the test-only `conftest` user (CONFIG GET only; run-redis-acl.mjs adds it to the
// test server, never to the template), so a dropped or mistyped line fails here.
import type { Redis } from 'ioredis';
import { client, closeClients } from './acl-client';

let conf: Redis;
beforeAll(() => {
  conf = client('conftest');
});
afterAll(async () => {
  await closeClients();
});

async function configValue(name: string): Promise<string> {
  const raw: unknown = await conf.call('CONFIG', 'GET', name);
  if (!Array.isArray(raw) || raw.length !== 2)
    throw new Error(`CONFIG GET ${name}: ${String(raw)}`);
  return String(raw[1]);
}

const MB = 1024 * 1024;

describe('redis.conf client and database limits', () => {
  it.each([
    ['databases', '1'],
    ['maxclients', '256'],
    ['maxmemory-clients', String(32 * MB)],
    ['client-query-buffer-limit', String(32 * MB)],
    ['proto-max-bulk-len', String(8 * MB)],
    ['timeout', '0'],
    ['maxmemory', String(256 * MB)],
    ['maxmemory-policy', 'noeviction'],
  ])('%s = %s', async (name, value) => {
    expect(await configValue(name)).toBe(value);
  });

  it('the query buffer limit is at least the largest bulk a client may send', async () => {
    const queryBuffer = Number(await configValue('client-query-buffer-limit'));
    expect(queryBuffer).toBeGreaterThanOrEqual(Number(await configValue('proto-max-bulk-len')));
  });

  it('conftest itself can do nothing else', async () => {
    await expect(conf.call('CONFIG', 'SET', 'maxclients', '10')).rejects.toThrow(/^NOPERM /);
    await expect(conf.get('wallet:1')).rejects.toThrow(/^NOPERM /);
  });
});
