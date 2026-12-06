import { workerRefCurrent, workerRefMatch, type EpochScope } from '@repo/shared';
import { episodeAlert, episodeRef } from '../episode-ref';

// P11-S6 SA M-1r (b), round 4: the api renders a worker episode ref only while its period is the
// current one, the one before or the one after (shared notify-worker-refs.ts, one period table in
// shared episode-periods.ts). Built here by the worker's own episodeRef, so a producer and the
// api's check can never disagree on a period's length.
const ORDER = 'cmh1orderid0000000000001';
const TRANSFER = 'cmh1transfer000000000001';
const NOW = 1_794_824_400_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const SCOPES: readonly (readonly [EpochScope, string, number])[] = [
  ['review', ORDER, HOUR],
  ['ton', ORDER, HOUR],
  ['cu', TRANSFER, HOUR],
  ['lock', ORDER, HOUR],
  ['abandoned', ORDER, DAY],
  ['held', ORDER, HOUR],
  ['heldlate', ORDER, DAY],
  ['heldlive', ORDER, DAY],
];

function currentAt(scope: EpochScope, subject: string, builtAt: number): boolean {
  const refId = episodeRef(subject, scope, builtAt);
  if (refId === null) throw new Error('no ref');
  const match = workerRefMatch({ kind: 'OWNER_ALERT', alert: episodeAlert(scope), refId });
  if (match === null) throw new Error(`shape refused: ${refId}`);
  return workerRefCurrent(match, NOW);
}

describe('episode refs and the api freshness check', () => {
  it.each(SCOPES)('%s: built one period either side of now is current', (scope, subject, p) => {
    for (const offset of [-p, 0, p]) expect(currentAt(scope, subject, NOW + offset)).toBe(true);
  });

  it.each(SCOPES)('%s: built two periods away is not', (scope, subject, p) => {
    expect(currentAt(scope, subject, NOW - 2 * p)).toBe(false);
    expect(currentAt(scope, subject, NOW + 2 * p)).toBe(false);
  });
});
