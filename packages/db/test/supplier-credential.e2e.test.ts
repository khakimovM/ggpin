import { describe, expect, it } from 'vitest';
import { expectGuard } from './check-helpers';
import { db } from './client';
import { failure } from './production-roles';
import {
  insertCredential,
  keyAudit,
  newCredentialId,
  revokeKey,
  sealedFixture,
  setAudit,
  setKey,
} from './supplier-key-fixtures';

// SupplierCredential (migration supplier_credential, D-120): the supplier API key chain of the
// admin panel: the chain and its audit row. The envelope and the CHECKs:
// supplier-credential-envelope.e2e.test.ts; the checks table and the production roles:
// supplier-credential-roles.e2e.test.ts.
const NO_AUDIT = 'has no audit row of this very change';
const NOT_HEAD = 'is not the head';
const refusal = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'written',
    (e: unknown) => failure(e),
  );

describe('SupplierCredential: the chain', () => {
  it('SET, replace, revoke, set again: a straight line stamped by the database clock', async () => {
    const first = await setKey(db, null);
    const second = await setKey(db, first);
    const revoked = await revokeKey(db, second);
    const third = await setKey(db, revoked);
    const rows = await db.supplierCredential.findMany({ orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => [r.id, r.kind, r.prevId])).toEqual([
      [first, 'SET', null],
      [second, 'SET', first],
      [revoked, 'REVOKE', second],
      [third, 'SET', revoked],
    ]);
    expect(new Set(rows.map((r) => r.createdAt.getTime())).size).toBe(4);
    expect(Math.abs((rows[3]?.createdAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
  });

  it('cannot fork: a second start, a row after a non-head, after an unknown row', async () => {
    const first = await setKey(db, null);
    await expectGuard(setKey(db, null), 'has a chain already');
    const second = await setKey(db, first);
    await expectGuard(setKey(db, first), NOT_HEAD);
    await expectGuard(revokeKey(db, first), NOT_HEAD);
    await expectGuard(setKey(db, 'cred-unknown'), NOT_HEAD);
    expect(await db.supplierCredential.count()).toBe(2);
    expect((await db.supplierCredential.findUnique({ where: { prevId: first } }))?.id).toBe(second);
  });

  it('the unique indexes behind the trigger: one successor, one start per supplier', async () => {
    const indexes = await db.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
      WHERE tablename = 'SupplierCredential' AND indexdef LIKE 'CREATE UNIQUE%'`;
    const defs = indexes.map((i) => i.indexdef);
    for (const column of ['("prevId")', '("sealId")', '("sealDigest")']) {
      expect(defs.some((d) => d.endsWith(column))).toBe(true);
    }
    expect(defs.some((d) => d.endsWith('(supplier) WHERE ("prevId" IS NULL)'))).toBe(true);
  });

  it('only a key in force can be revoked; a REVOKE never starts a chain', async () => {
    const first = await setKey(db, null);
    const revoked = await revokeKey(db, first);
    await expectGuard(revokeKey(db, revoked), 'only a key in force can be revoked');
    expect(await db.supplierCredential.count()).toBe(2);
  });

  it('a REVOKE as the first row is refused (it names no row, so no audit row can match)', async () => {
    const id = newCredentialId();
    await keyAudit(db, id, 'SUPPLIER_KEY_REVOKE', { supplier: 'BUYPIN', revokedId: '' });
    await expectGuard(insertCredential(db, id, 'REVOKE', null, null), NO_AUDIT);
  });
});

describe('SupplierCredential: the audit row', () => {
  it('needs the ADMIN audit row of its own id, action, target, supplier, digest and head', async () => {
    const sealed = sealedFixture();
    await expectGuard(insertCredential(db, newCredentialId(), 'SET', null, sealed), NO_AUDIT);
    const good = {
      supplier: 'BUYPIN',
      sealDigest: sealed.sealDigest,
      kid: sealed.kid,
      sealId: sealed.sealId,
      replacesId: null,
    };
    const noReplacesId = { supplier: 'BUYPIN', sealDigest: sealed.sealDigest, kid: sealed.kid };
    type Case = [
      'SUPPLIER_KEY_SET' | 'SUPPLIER_KEY_REVOKE',
      Record<string, string | null>,
      string?,
      string?,
    ];
    const cases: Case[] = [
      ['SUPPLIER_KEY_REVOKE', good],
      ['SUPPLIER_KEY_SET', { ...good, supplier: 'MOOGOLD' }],
      ['SUPPLIER_KEY_SET', { ...good, sealDigest: 'f'.repeat(64) }],
      ['SUPPLIER_KEY_SET', { supplier: 'BUYPIN', replacesId: null }],
      ['SUPPLIER_KEY_SET', good, 'other-target'],
      // The head the admin saw must be the head the row follows: a missing key is no null.
      ['SUPPLIER_KEY_SET', noReplacesId],
      ['SUPPLIER_KEY_SET', { ...good, replacesId: 'cred-other' }],
      // Only an admin writes a key (never SYSTEM or the CLI).
      ['SUPPLIER_KEY_SET', good, undefined, 'SYSTEM'],
      ['SUPPLIER_KEY_SET', good, undefined, 'CLI'],
    ];
    for (const [action, after, target, actor] of cases) {
      const id = newCredentialId();
      await keyAudit(db, id, action, after, target ?? id, actor ?? 'ADMIN');
      await expectGuard(insertCredential(db, id, 'SET', null, sealed), NO_AUDIT);
    }
    const first = await setKey(db, null, sealed);
    // A replacement's audit row names the head it replaces, not null.
    const next = sealedFixture();
    const nullHead = newCredentialId();
    await setAudit(db, nullHead, next, null);
    await expectGuard(insertCredential(db, nullHead, 'SET', first, next), NO_AUDIT);
    // A REVOKE's audit row must name the very row it revokes, and come from an admin.
    const wrong = newCredentialId();
    await keyAudit(db, wrong, 'SUPPLIER_KEY_REVOKE', { supplier: 'BUYPIN', revokedId: 'other' });
    await expectGuard(insertCredential(db, wrong, 'REVOKE', first, null), NO_AUDIT);
    const system = newCredentialId();
    const revokeAfter = { supplier: 'BUYPIN', revokedId: first };
    await keyAudit(db, system, 'SUPPLIER_KEY_REVOKE', revokeAfter, system, 'SYSTEM');
    await expectGuard(insertCredential(db, system, 'REVOKE', first, null), NO_AUDIT);
    expect(await db.supplierCredential.count()).toBe(1);
  });

  it('one audit row writes one key; one envelope goes in once (replay)', async () => {
    const sealed = sealedFixture();
    const first = await setKey(db, null, sealed);
    // The same id (its audit row) again: that row names the head it replaced (none), which is
    // no head any more, so the guard refuses before the primary key even looks.
    await expectGuard(insertCredential(db, first, 'SET', null, sealed), 'has a chain already');
    expect(await refusal(insertCredential(db, first, 'SET', first, sealed))).toContain(NO_AUDIT);
    const revoked = await revokeKey(db, first);
    expect(await refusal(setKey(db, revoked, sealed))).toMatch(
      /duplicate key value violates unique constraint "SupplierCredential_(sealId|sealDigest)_key"/,
    );
  });
});
