import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { adapterHealthKey, FRAGMENT_HEALTH_KEY } from './fulfillment/health-keys';
import { BANKFEED_PROCESS_HEARTBEAT_KEY, WORKER_HEARTBEAT_KEY } from './health';
import { QUEUE_PROCESSES } from './queues';
import {
  REDIS_ACL_USER_OF_PROCESS,
  REDIS_KEY_OWNERS,
  redisAclTokensOf,
  redisPatternMatches,
} from './redis-key-owners';
import { BANK_FEED_HEARTBEAT_KEY, BANK_FEED_LEADER_KEY, walletCacheKey } from './wallet/cache-keys';

// P11-S6 audit L-3: every role line of the production ACL template grants exactly the key, selector
// and channel tokens REDIS_KEY_OWNERS + QUEUES_BY_PROCESS give that process; a wildcard grant fails.
// Plain text parsing, no Redis: runs in `npm test`. The real-Redis deny matrix built from the same map
// is apps/worker/test/redis-acl/redis-acl-owners.roles-spec.ts.
const ACL = fileURLToPath(new URL('../../../deploy/env/redis-users.acl.example', import.meta.url));

interface ParsedLine {
  readonly keys: string[];
  readonly selectors: string[];
  readonly channels: string[];
  readonly rest: string[];
}

function aclLine(user: string): string {
  const line = readFileSync(ACL, 'utf8')
    .split(/\r?\n/)
    .find((l) => l.startsWith(`user ${user} `));
  if (line === undefined) throw new Error(`no ACL line for ${user}`);
  return line;
}

/** Splits one ACL user line into key / selector / channel tokens and the rest (command rules). */
function parse(line: string): ParsedLine {
  const selectors: string[] = [];
  const outside = line.replace(/\(([^)]*)\)/g, (_m, body: string) => {
    selectors.push(body.trim().split(/\s+/).join(' '));
    return ' ';
  });
  const keys: string[] = [];
  const channels: string[] = [];
  const rest: string[] = [];
  for (const token of outside.split(/\s+/).filter(Boolean)) {
    if (/^(%R?W?)?~/.test(token) || token === 'allkeys') keys.push(token);
    else if (token.startsWith('&') || token === 'allchannels') channels.push(token);
    else rest.push(token);
  }
  return { keys, selectors, channels, rest };
}

const sorted = (list: readonly string[]): string[] => [...list].sort();
const WILDCARDS = ['~*', '%R~*', '%W~*', '%RW~*', 'allkeys', '~bull:*', '&*', 'allchannels'];

describe('Redis ACL template: key, selector and channel tokens per role', () => {
  it.each(QUEUE_PROCESSES)('the %s line carries exactly the tokens of the map', (process) => {
    const parsed = parse(aclLine(REDIS_ACL_USER_OF_PROCESS[process]));
    const expected = redisAclTokensOf(process);
    expect(new Set(parsed.keys).size).toBe(parsed.keys.length);
    expect(sorted(parsed.keys)).toEqual(sorted(expected.keys));
    expect(sorted(parsed.selectors)).toEqual(sorted(expected.selectors));
    expect(sorted(parsed.channels)).toEqual(sorted(expected.channels));
    expect(parsed.rest).toContain('resetchannels');
  });

  it.each(QUEUE_PROCESSES)('the %s line grants no wildcard', (process) => {
    const line = aclLine(REDIS_ACL_USER_OF_PROCESS[process]);
    const parsed = parse(line);
    const all = [
      ...parsed.keys,
      ...parsed.channels,
      ...parsed.selectors.flatMap((s) => s.split(' ')),
    ];
    for (const wildcard of WILDCARDS) expect(all).not.toContain(wildcard);
  });

  it.each(['default', 'healthcheck', 'ops'])('%s has no key, selector or channel', (user) => {
    const parsed = parse(aclLine(user));
    expect([...parsed.keys, ...parsed.selectors, ...parsed.channels]).toEqual([]);
    expect(parsed.rest).toEqual(expect.arrayContaining(['resetkeys', 'resetchannels', '-@all']));
  });

  // CR #5: no role may switch databases (data hidden in DB1–15) or load scripts that outlive a call.
  it.each(QUEUE_PROCESSES)('the %s line refuses SELECT, MOVE, COPY and SCRIPT', (process) => {
    const { rest } = parse(aclLine(REDIS_ACL_USER_OF_PROCESS[process]));
    for (const rule of ['-select', '-move', '-copy', '-script', '-dbsize', '-memory']) {
      expect(rest).toContain(rule);
    }
    // A rule after `-script` would re-open a subcommand (e.g. +script|load).
    expect(rest.filter((r) => r.startsWith('+script'))).toEqual([]);
  });

  it('a mutated line (bankfeed + ~worker:heartbeat) would not match the map', () => {
    const mutated = parse(`${aclLine('bankfeed')} ~worker:heartbeat`);
    expect(sorted(mutated.keys)).not.toEqual(sorted(redisAclTokensOf('bankfeed').keys));
  });
});

describe('REDIS_KEY_OWNERS', () => {
  it('patterns are unique, each sample falls under its own pattern and no other', () => {
    const patterns = REDIS_KEY_OWNERS.map((o) => o.pattern);
    expect(new Set(patterns).size).toBe(patterns.length);
    for (const owner of REDIS_KEY_OWNERS) {
      const hits = REDIS_KEY_OWNERS.filter((o) => redisPatternMatches(o.pattern, owner.sample));
      expect(hits.map((o) => o.pattern)).toEqual([owner.pattern]);
    }
  });

  it('every shared key constant falls under exactly one pattern', () => {
    for (const key of [
      WORKER_HEARTBEAT_KEY,
      BANKFEED_PROCESS_HEARTBEAT_KEY,
      BANK_FEED_HEARTBEAT_KEY,
      BANK_FEED_LEADER_KEY,
      FRAGMENT_HEALTH_KEY,
      adapterHealthKey('FRAGMENT'),
      adapterHealthKey('BUYPIN'),
      walletCacheKey('u1'),
    ]) {
      expect(REDIS_KEY_OWNERS.filter((o) => redisPatternMatches(o.pattern, key))).toHaveLength(1);
    }
  });

  it('the fulfillment worker writes the adapter health and the api only reads it', () => {
    const owner = REDIS_KEY_OWNERS.find((o) =>
      redisPatternMatches(o.pattern, adapterHealthKey('BUYPIN')),
    );
    expect(owner?.access).toEqual({ fulfillment: 'rw', api: 'r' });
    expect(redisAclTokensOf('api').keys).toContain('%R~adapter:health:*');
  });

  it('no pattern reaches into the BullMQ prefix', () => {
    for (const owner of REDIS_KEY_OWNERS) {
      expect(redisPatternMatches(owner.pattern, 'bull:fulfill-order:wait')).toBe(false);
    }
  });

  it('every pattern has a writer (rw), and only the api reads foreign keys', () => {
    for (const owner of REDIS_KEY_OWNERS) {
      expect(Object.values(owner.access)).toContain('rw');
      for (const [process, access] of Object.entries(owner.access)) {
        if (access === 'r') expect(process).toBe('api');
      }
    }
  });
});
