import { describe, expect, it } from 'vitest';
import { db } from './client';
import { createUser } from './factories';

// Phase 10 S2 review round 3 (SA R3-2; migration p10_promo_checks): two crossing late bindings
// (A -> B and B -> A at the same time) never both commit. ggpin_user_referrer_guard locks the
// inviter's row FOR SHARE, so the second binding waits for the first COMMIT and then sees its invitee.

/** True while some backend of this database waits for a lock. */
async function lockWaitSeen(): Promise<boolean> {
  const [row] = await db.$queryRaw<{ n: bigint }[]>`
    SELECT count(*)::bigint AS n FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  return (row?.n ?? 0n) > 0n;
}

describe('User.referredById: crossing late bindings (SA R3-2)', () => {
  it('A -> B is open while B -> A runs: B -> A waits, then is refused; no cycle commits', async () => {
    const [a, b] = [await createUser(), await createUser()];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let bound: () => void = () => undefined;
    const firstBound = new Promise<void>((resolve) => {
      bound = resolve;
    });
    // Transaction 1 binds A -> B and stays open until the second binding has run into it.
    const first = db.$transaction(
      async (tx) => {
        await tx.user.update({ where: { id: a.id }, data: { referredById: b.id } });
        bound();
        await gate;
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
    await firstBound;
    let secondDone = false;
    const second = db.user
      .update({ where: { id: b.id }, data: { referredById: a.id } })
      .finally(() => {
        secondDone = true;
      });
    // Hold transaction 1 open until B -> A is either blocked on a lock (the guard's FOR SHARE meets
    // the open UPDATE) or already finished (it did not wait: the lock is missing). Bounded at 10 s.
    for (let i = 0; i < 100 && !secondDone && !(await lockWaitSeen()); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    release();
    const [r1, r2] = await Promise.allSettled([first, second]);
    expect(r1.status).toBe('fulfilled');
    expect(r2.status).toBe('rejected');
    if (r2.status === 'rejected') {
      expect(String(r2.reason)).toMatch(/already invited others|deadlock/);
    }
    const rows = await db.user.findMany({ where: { id: { in: [a.id, b.id] } } });
    const inviter = new Map(rows.map((row) => [row.id, row.referredById]));
    expect([inviter.get(a.id), inviter.get(b.id)]).toEqual([b.id, null]);
  });
});
