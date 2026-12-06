import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { queuesOfProcess, queuesOfWorkerRole } from './index';

// P11-S6 audit I-3: the production Redis ACL template grants each process exactly the BullMQ
// queues QUEUES_BY_PROCESS says it opens. A queue added to one side only shows up here, not as a
// NOPERM at boot in production (too few) or as a reach into another role's queue (too many).
// Plain text parsing, no Redis: runs in `npm test`.
const ACL = fileURLToPath(new URL('../../../deploy/env/redis-users.acl.example', import.meta.url));

/** The `~bull:<queue>:*` key patterns of one ACL user line. */
function bullQueuesOf(user: string): string[] {
  const line = readFileSync(ACL, 'utf8')
    .split(/\r?\n/)
    .find((l) => l.startsWith(`user ${user} `));
  if (line === undefined) throw new Error(`no ACL line for ${user}`);
  return line
    .split(/\s+/)
    .map((token) => /^~bull:([a-z0-9-]+):\*$/.exec(token)?.[1])
    .filter((queue): queue is string => queue !== undefined);
}

const sorted = (list: readonly string[]): string[] => [...list].sort();

describe('Redis ACL template: BullMQ queues per process', () => {
  it.each([
    ['api', queuesOfProcess('api')],
    ['worker', queuesOfWorkerRole('fulfillment')],
    ['bankfeed', queuesOfWorkerRole('bankfeed')],
  ] as const)('the %s user may touch exactly its own queues', (user, queues) => {
    const granted = bullQueuesOf(user);
    expect(new Set(granted).size).toBe(granted.length);
    expect(sorted(granted)).toEqual(sorted(queues));
  });

  it('no other user may touch any queue', () => {
    for (const user of ['default', 'healthcheck', 'ops']) {
      expect(bullQueuesOf(user)).toEqual([]);
    }
  });
});
