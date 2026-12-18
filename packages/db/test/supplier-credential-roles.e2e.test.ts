import { describe, expect, it } from 'vitest';
import { expectCheck, expectGuard } from './check-helpers';
import { db } from './client';
import { asRole, failure, type Tx } from './production-roles';
import {
  insertCheck,
  insertCredential,
  newCredentialId,
  revokeKey,
  sealedFixture,
  setAudit,
  setKey,
} from './supplier-key-fixtures';

// SupplierCredentialCheck and both tables under the production roles (migration
// supplier_credential, D-120; deploy/postgres/grants.sql through production-roles.ts).
const refusal = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'written',
    (e: unknown) => failure(e),
  );

describe('SupplierCredentialCheck', () => {
  it('a panel check names a SET row of its supplier; a file check names none', async () => {
    const first = await setKey(db, null);
    await insertCheck(db, 'PANEL', first, 'OK', 'WXYZ');
    await insertCheck(db, 'FILE', null, 'REJECTED', 'abcd');
    await insertCheck(db, 'PANEL', first, 'DECRYPT_FAILED', null);
    const revoked = await revokeKey(db, first);
    await expectGuard(insertCheck(db, 'PANEL', revoked, 'OK', 'WXYZ'), 'is no SET row of');
    const rows = await db.supplierCredentialCheck.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => [r.source, r.status, r.last4])).toEqual([
      ['PANEL', 'OK', 'WXYZ'],
      ['FILE', 'REJECTED', 'abcd'],
      ['PANEL', 'DECRYPT_FAILED', null],
    ]);
    expect(Math.abs((rows[0]?.createdAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
  });

  it('the CHECK: statuses, source and row, last4 only of an opened key and exactly 4 visible chars', async () => {
    const first = await setKey(db, null);
    const bad: [Parameters<typeof insertCheck>[1], string | null, string, string | null][] = [
      ['PANEL', first, 'NO_KEY', 'WXYZ'],
      ['PANEL', null, 'OK', 'WXYZ'],
      ['FILE', first, 'OK', 'WXYZ'],
      ['PANEL', first, 'OK', null],
      ['PANEL', first, 'OK', 'WXY'],
      ['PANEL', first, 'OK', 'WX Z'],
      ['PANEL', first, 'INVALID', 'WXYZ'],
      ['PANEL', first, 'DECRYPT_FAILED', 'WXYZ'],
    ];
    for (const [source, credentialId, status, last4] of bad) {
      await expectCheck(
        insertCheck(db, source, credentialId, status, last4),
        'SupplierCredentialCheck_values_check',
      );
    }
  });

  it('both tables are append-only for everyone', async () => {
    const first = await setKey(db, null);
    await insertCheck(db, 'PANEL', first, 'OK', 'WXYZ');
    for (const sql of [
      `UPDATE "SupplierCredential" SET "kind" = 'REVOKE'`,
      `DELETE FROM "SupplierCredential"`,
      `UPDATE "SupplierCredentialCheck" SET "status" = 'REJECTED'`,
      `DELETE FROM "SupplierCredentialCheck"`,
    ]) {
      expect(await refusal(db.$executeRawUnsafe(sql)), sql).toContain('is append-only');
    }
  });
});

describe('supplier keys under the production roles', () => {
  it('the api appends chain rows and reads checks; never UPDATE, DELETE or a check', async () => {
    const ok = await asRole('api', async (tx) => {
      const first = await setKey(tx, null);
      await revokeKey(tx, first);
      if ((await tx.supplierCredential.count()) !== 2) throw new Error('not read back');
      await tx.supplierCredentialCheck.findMany();
    });
    expect(failure(ok)).toBe('undefined');
    const first = await setKey(db, null);
    for (const sql of [
      `UPDATE "SupplierCredential" SET "kind" = 'REVOKE'`,
      `DELETE FROM "SupplierCredential"`,
      `INSERT INTO "SupplierCredentialCheck" ("id", "supplier", "source", "credentialId", "status", "last4")
         VALUES ('chk-1', 'BUYPIN', 'PANEL', '${first}', 'OK', 'WXYZ')`,
    ]) {
      const error = await asRole('api', (tx) => tx.$executeRawUnsafe(sql));
      expect(failure(error), sql).toMatch(/permission denied/);
    }
  });

  it('the worker reads the chain and records checks; it never writes a key', async () => {
    const first = await setKey(db, null);
    const ok = await asRole('fulfillment', async (tx) => {
      const head = await tx.supplierCredential.findUnique({ where: { id: first } });
      if (head?.envelope === null || head === null) throw new Error('not read');
      await insertCheck(tx, 'PANEL', first, 'OK', 'WXYZ');
    });
    expect(failure(ok)).toBe('undefined');
    const sealed = sealedFixture();
    const id = newCredentialId();
    await setAudit(db, id, sealed, first);
    const write = await asRole('fulfillment', (tx) =>
      insertCredential(tx, id, 'SET', first, sealed),
    );
    expect(failure(write)).toMatch(/permission denied/);
    const change = await asRole('fulfillment', (tx) =>
      tx.$executeRawUnsafe(`UPDATE "SupplierCredentialCheck" SET "status" = 'OK'`),
    );
    expect(failure(change)).toMatch(/permission denied/);
  });

  it('the bank feed sees neither table', async () => {
    await setKey(db, null);
    for (const read of [
      (tx: Tx) => tx.supplierCredential.findMany(),
      (tx: Tx) => tx.supplierCredentialCheck.findMany(),
    ]) {
      expect(failure(await asRole('bankfeed', read))).toMatch(/permission denied/);
    }
  });
});
