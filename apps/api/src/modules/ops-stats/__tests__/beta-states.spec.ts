import { ORDER_ACTORS, canTransition } from '@repo/shared';
import { MAY_ENTER_REVIEW, MAY_STILL_DELIVER } from '../beta-states';

// The state lists the stats SQL uses, derived from the state machine. Pinned here so a change of
// the machine that moves them is seen (and the report's meaning reviewed) in the same change.

describe('stats state lists (derived from ORDER_TRANSITIONS)', () => {
  it('may still deliver: every undecided state, never a final one', () => {
    expect([...MAY_STILL_DELIVER].sort()).toEqual(
      ['HELD', 'NEEDS_REVIEW', 'PAID', 'PROCESSING', 'QUEUED'].sort(),
    );
  });

  it('may enter review: exactly the states with an edge into NEEDS_REVIEW (any actor)', () => {
    expect([...MAY_ENTER_REVIEW].sort()).toEqual(['HELD', 'PAID', 'PROCESSING', 'QUEUED'].sort());
    for (const from of MAY_ENTER_REVIEW) {
      expect(ORDER_ACTORS.some((actor) => canTransition(from, 'NEEDS_REVIEW', actor))).toBe(true);
    }
  });
});
