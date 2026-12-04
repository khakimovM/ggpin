import { describe, expect, it } from 'vitest';
import { expectCheck } from './check-helpers';
import { db } from './client';

// Migration 20261129100000_p9_admin_indexes (p9 S10a): AuditLog_actor_check, the admin read
// indexes and AdminSession.userAgent.

const audit = (actorType: string, actorId: string | null) =>
  db.auditLog.create({
    data: {
      actorType,
      actorId,
      action: 'E2E_ACTOR_CHECK',
      targetType: 'E2E',
      targetId: 'actor-check',
    },
  });

const ROLLBACK = 'rollback-on-purpose';

describe('AuditLog_actor_check', () => {
  it('accepts the three writers: CLI and SYSTEM without an actorId, ADMIN with one', async () => {
    await audit('CLI', null);
    await audit('SYSTEM', null);
    const admin = await audit('ADMIN', 'cmadmin00000000000000001');
    expect(admin.actorType).toBe('ADMIN');
  });

  it('rejects an ADMIN row without an actorId or with an empty one', async () => {
    await expectCheck(audit('ADMIN', null), 'AuditLog_actor_check');
    await expectCheck(audit('ADMIN', ''), 'AuditLog_actor_check');
  });

  it('rejects a SYSTEM or CLI row that names an actor (both ways, SA-2)', async () => {
    await expectCheck(audit('CLI', 'cli-actor'), 'AuditLog_actor_check');
    await expectCheck(audit('SYSTEM', 'reconciler'), 'AuditLog_actor_check');
    await expectCheck(audit('CLI', ''), 'AuditLog_actor_check');
    await expectCheck(audit('SYSTEM', ''), 'AuditLog_actor_check');
  });

  it.each(['USER', 'admin', 'cli', 'WORKER', '', 'ADMIN '])(
    'rejects the unknown actorType %j',
    async (actorType) => {
      await expectCheck(audit(actorType, 'someone'), 'AuditLog_actor_check');
    },
  );

  it('is validated, with exactly the planned definition', async () => {
    const rows = await db.$queryRaw<{ validated: boolean; def: string }[]>`
      SELECT convalidated AS validated, pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conname = 'AuditLog_actor_check' AND conrelid = '"AuditLog"'::regclass`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.validated).toBe(true);
    expect(rows[0]?.def).toBe(
      `CHECK ((("actorType" = ANY (ARRAY['ADMIN'::text, 'SYSTEM'::text, 'CLI'::text])) AND (("actorType" = 'ADMIN'::text) = ("actorId" IS NOT NULL)) AND (("actorId" IS NULL) OR ("actorId" <> ''::text))))`,
    );
  });

  it('VALIDATE refuses a table that already holds a bad row (the deploy would fail, not skip it)', async () => {
    const outcome = await db
      .$transaction(async (tx) => {
        await tx.$executeRaw`ALTER TABLE "AuditLog" DROP CONSTRAINT "AuditLog_actor_check"`;
        await tx.$executeRaw`
          INSERT INTO "AuditLog" ("id", "actorType", "actorId", "action", "targetType", "targetId")
          VALUES ('e2e-bad-actor', 'USER', NULL, 'E2E_ACTOR_CHECK', 'E2E', 'actor-check')`;
        await tx.$executeRaw`
          ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actor_check" CHECK (
            ("actorType" IN ('ADMIN', 'SYSTEM', 'CLI'))
            AND (("actorType" = 'ADMIN') = ("actorId" IS NOT NULL))
            AND ("actorId" IS NULL OR "actorId" <> '')
          ) NOT VALID`;
        const error: unknown = await tx.$executeRaw`
          ALTER TABLE "AuditLog" VALIDATE CONSTRAINT "AuditLog_actor_check"`.then(
          () => undefined,
          (e: unknown) => e,
        );
        throw error instanceof Error ? error : new Error(ROLLBACK);
      })
      .then(
        () => 'committed',
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      );
    expect(outcome).toContain('AuditLog_actor_check');
    // Rolled back: the constraint is still there and validated, the bad row is gone.
    expect(await db.auditLog.count({ where: { id: 'e2e-bad-actor' } })).toBe(0);
    await expectCheck(audit('USER', 'someone'), 'AuditLog_actor_check');
  });
});

describe('p9 admin indexes', () => {
  const EXPECTED: Record<string, string> = {
    User_createdAt_idx: 'ON public."User" USING btree ("createdAt")',
    User_lastSeenAt_idx: 'ON public."User" USING btree ("lastSeenAt")',
    User_username_lower_idx: 'ON public."User" USING btree (lower(username))',
    LedgerEntry_kind_createdAt_idx: 'ON public."LedgerEntry" USING btree (kind, "createdAt")',
    Order_status_deliveredAt_idx: 'ON public."Order" USING btree (status, "deliveredAt")',
    Payment_status_confirmedAt_idx: 'ON public."Payment" USING btree (status, "confirmedAt")',
    AuditLog_action_createdAt_idx: 'ON public."AuditLog" USING btree (action, "createdAt")',
  };

  it('every index exists in pg_indexes with the planned columns', async () => {
    const rows = await db.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND indexname = ANY(${Object.keys(EXPECTED)})`;
    const found = new Map(rows.map((row) => [row.indexname, row.indexdef]));
    for (const [name, tail] of Object.entries(EXPECTED)) {
      expect(found.get(name), name).toBe(`CREATE INDEX "${name}" ${tail}`);
    }
  });
});

describe('AdminSession.userAgent', () => {
  it('is a nullable text column', async () => {
    const rows = await db.$queryRaw<{ data_type: string; is_nullable: string }[]>`
      SELECT data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'AdminSession' AND column_name = 'userAgent'`;
    expect(rows).toEqual([{ data_type: 'text', is_nullable: 'YES' }]);
  });
});
