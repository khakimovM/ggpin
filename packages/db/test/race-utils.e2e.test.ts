import { describe, expect, it } from 'vitest';
import { db } from './client';
import { createUser } from './factories';
import { heldTransaction } from './race-utils';

// The race helpers must never leave a transaction open past the test that made it: an open one
// keeps its locks for 60 s, and the next test's TRUNCATE (setup.ts) waits for them until the hook
// times out (the db e2e flake of 2026-11-30). The two tests run in this order (one file, serial).

let forgotten: ReturnType<typeof heldTransaction<string>>['done'] | null = null;

describe('heldTransaction', () => {
  it('a test may end without releasing it (a failed test does exactly that)', async () => {
    const held = heldTransaction(async (tx) => {
      const user = await createUser();
      // A row lock and a write in the held transaction, as the race tests take them.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR UPDATE`;
      await tx.user.update({ where: { id: user.id }, data: { firstName: 'held' } });
      return user.id;
    });
    await held.ready;
    forgotten = held.done;
  });

  it('the next test starts with it rolled back: no transaction is left open', async () => {
    expect(forgotten).not.toBeNull();
    const result = await forgotten;
    expect(result?.ok).toBe(false);
    if (result?.ok === false) {
      expect(String(result.error)).toContain('without releasing its held transaction');
    }
    const open = await db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid()
        AND state LIKE 'idle in transaction%'`;
    expect(open[0]?.n).toBe(0n);
    expect(await db.user.count()).toBe(0);
  });
});
