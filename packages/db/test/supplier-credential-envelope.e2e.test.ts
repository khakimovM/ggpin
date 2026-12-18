import { describe, expect, it } from 'vitest';
import { expectCheck, expectGuard } from './check-helpers';
import { db } from './client';
import { failure } from './production-roles';
import {
  insertCredential,
  keyAudit,
  newCredentialId,
  realSealedFixture,
  sealedFixture,
  setAudit,
  setKey,
  testSealPublicKey,
} from './supplier-key-fixtures';

// SupplierCredential envelope checks and CHECKs (migration supplier_credential, D-120). The chain
// and its audit row: supplier-credential.e2e.test.ts.
const MISMATCH = 'envelope does not match its columns';
const refusal = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'written',
    (e: unknown) => failure(e),
  );

describe('SupplierCredential: what the browser really seals goes in', () => {
  // Every canonical base64url spelling of 65 and 536 bytes must pass: the last character of
  // each carries two zero bits (16 letters). The old class [AQgw] let only 1 real sealing in 16
  // through; 60 sealings in a row all passing it would be a 16^-60 chance.
  it('60 real sealings (sealSupplierKey + supplierEnvelopeText) pass the guard', async () => {
    const publicKey = await testSealPublicKey();
    const lastChars = new Set<string>();
    let head: string | null = null;
    for (let i = 0; i < 60; i += 1) {
      const sealed = await realSealedFixture(publicKey);
      const parsed = JSON.parse(sealed.envelope) as { epk: string; ct: string };
      lastChars.add(parsed.epk.slice(-1)).add(parsed.ct.slice(-1));
      head = await setKey(db, head, sealed);
    }
    expect(await db.supplierCredential.count()).toBe(60);
    // The run did see last characters outside the old class.
    expect([...lastChars].some((c) => !'AQgw'.includes(c))).toBe(true);
  });
});

describe('SupplierCredential: the envelope and the CHECKs', () => {
  it('refuses an envelope that does not match its columns, its shape or its digest', async () => {
    const last = (c: string) => sealedFixture({ ct: `${'A'.repeat(714)}${c}` });
    const bad = [
      sealedFixture({ v: 2 }),
      sealedFixture({ alg: 'ECDH-P384+HKDF-SHA384+A256GCM' }),
      sealedFixture({ ct: `${'A'.repeat(713)}Q`, x: '1' }),
      last('B'),
      last('_'),
      sealedFixture({ ct: 'A'.repeat(714) }),
      sealedFixture({ iv: `${'A'.repeat(15)}*` }),
      // epk: first byte 0x04 (B then A..P), last character two zero bits.
      sealedFixture({ epk: `C${'A'.repeat(86)}` }),
      sealedFixture({ epk: `BQ${'A'.repeat(85)}` }),
      sealedFixture({ epk: `BA${'A'.repeat(84)}B` }),
      { ...sealedFixture(), kid: 'fedcba9876543210' },
      { ...sealedFixture(), sealId: '0b4e28ba-2fa1-4d2b-883f-0016d3cca427' },
      { ...sealedFixture(), sealDigest: 'e'.repeat(64) },
    ];
    for (const sealed of bad) {
      const id = newCredentialId();
      await setAudit(db, id, sealed, null);
      expect(await refusal(insertCredential(db, id, 'SET', null, sealed))).toContain(MISMATCH);
    }
    // Each of the 16 allowed last characters goes in.
    let head: string | null = null;
    for (const c of 'AEIMQUYcgkosw048') head = await setKey(db, head, last(c));
    const id = newCredentialId();
    const notJson = { ...sealedFixture(), envelope: 'x'.repeat(961) };
    await setAudit(db, id, notJson, head);
    await expectGuard(insertCredential(db, id, 'SET', head, notJson), 'is no JSON object');
    expect(await db.supplierCredential.count()).toBe(16);
  });

  it('the CHECKs: supplier list, SET fields in shape, REVOKE without them', async () => {
    const sealed = sealedFixture();
    const moogold = newCredentialId();
    await setAudit(db, moogold, sealed, null, 'MOOGOLD');
    await expectCheck(
      db.$executeRaw`
        INSERT INTO "SupplierCredential" ("id", "supplier", "kind", "kid", "sealId", "envelope", "sealDigest")
        VALUES (${moogold}, 'MOOGOLD', 'SET', ${sealed.kid}, ${sealed.sealId}, ${sealed.envelope},
                ${sealed.sealDigest})`,
      'SupplierCredential_supplier_check',
    );
    const first = await setKey(db, null);
    const revoke = newCredentialId();
    await keyAudit(db, revoke, 'SUPPLIER_KEY_REVOKE', { supplier: 'BUYPIN', revokedId: first });
    await expectCheck(
      insertCredential(db, revoke, 'REVOKE', first, sealedFixture()),
      'SupplierCredential_kind_check',
    );
    // A SET without its kid (the trigger reads it as a mismatch first; the CHECK backs it).
    const noKid = newCredentialId();
    const fields = sealedFixture();
    await setAudit(db, noKid, fields, first);
    expect(
      await refusal(db.$executeRaw`
        INSERT INTO "SupplierCredential" ("id", "supplier", "kind", "prevId", "sealId", "envelope", "sealDigest")
        VALUES (${noKid}, 'BUYPIN', 'SET', ${first}, ${fields.sealId}, ${fields.envelope},
                ${fields.sealDigest})`),
    ).toContain(MISMATCH);
    const unknownKind = newCredentialId();
    await keyAudit(db, unknownKind, 'SUPPLIER_KEY_REVOKE', {
      supplier: 'BUYPIN',
      revokedId: first,
    });
    await expectCheck(
      db.$executeRaw`
        INSERT INTO "SupplierCredential" ("id", "supplier", "kind", "prevId")
        VALUES (${unknownKind}, 'BUYPIN', 'PAUSE', ${first})`,
      'SupplierCredential_kind_check',
    );
  });
});
