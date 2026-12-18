import { createHash, randomBytes, randomUUID, webcrypto } from 'node:crypto';
import {
  SUPPLIER_SEAL_CIPHERTEXT_BYTES,
  SUPPLIER_SEAL_EPK_BYTES,
  SUPPLIER_SEAL_IV_BYTES,
  sealSupplierKey,
  supplierEnvelopeText,
  supplierSealDigest,
  supplierSealPublicKeyOf,
  type SupplierSealPublicKey,
} from '@repo/shared';
import type { Tx } from './production-roles';

// Supplier key chain rows (migration supplier_credential, D-120). sealedFixture: the exact v1 text
// from random bytes (canonical base64url, epk starting with 0x04) — the database checks form,
// columns and digest, never the cryptography. realSealedFixture: the real browser sealing
// (sealSupplierKey + supplierEnvelopeText) to a throwaway test pair, so the trigger is held to
// what production writes.
type Sql = Pick<Tx, '$executeRaw'>;
let seq = 0;
export const newCredentialId = (): string => `cred-${String(process.pid)}-${String(++seq)}`;

const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

export interface SealedFixture {
  readonly kid: string;
  readonly sealId: string;
  readonly envelope: string;
  readonly sealDigest: string;
}

/** A v1 envelope text and its columns; `patch` changes fields of the JSON before it is digested. */
export function sealedFixture(patch: Record<string, unknown> = {}): SealedFixture {
  const kid = '0123456789abcdef';
  const sealId = randomUUID();
  const epk = randomBytes(SUPPLIER_SEAL_EPK_BYTES);
  epk[0] = 0x04;
  const body = {
    v: 1,
    alg: 'ECDH-P256+HKDF-SHA256+A256GCM',
    kid,
    sealId,
    epk: b64url(epk),
    iv: b64url(randomBytes(SUPPLIER_SEAL_IV_BYTES)),
    ct: b64url(randomBytes(SUPPLIER_SEAL_CIPHERTEXT_BYTES)),
    ...patch,
  };
  const envelope = JSON.stringify(body);
  const sealDigest = createHash('sha256').update(envelope).digest('hex');
  return { kid, sealId, envelope, sealDigest };
}

/** A throwaway seal pair's public half, as the SPA would pin it. */
export async function testSealPublicKey(): Promise<SupplierSealPublicKey> {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ]);
  const spki = Buffer.from(await webcrypto.subtle.exportKey('spki', pair.publicKey));
  return supplierSealPublicKeyOf(spki.toString('base64'));
}

/** What the admin SPA sends and the api stores: a real sealing of a fake key. */
export async function realSealedFixture(publicKey: SupplierSealPublicKey): Promise<SealedFixture> {
  const sealed = await sealSupplierKey({
    supplier: 'BUYPIN',
    key: 'fake-buypin-key-for-db-tests',
    publicKey,
  });
  return {
    kid: sealed.kid,
    sealId: sealed.sealId,
    envelope: supplierEnvelopeText(sealed),
    sealDigest: await supplierSealDigest(sealed),
  };
}

export async function keyAudit(
  tx: Sql,
  id: string,
  action: 'SUPPLIER_KEY_SET' | 'SUPPLIER_KEY_REVOKE',
  after: Record<string, string | null>,
  targetId = id,
  actorType = 'ADMIN',
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "AuditLog" ("id", "actorType", "actorId", "action", "targetType", "targetId", "after")
    VALUES (${id}, ${actorType}, ${actorType === 'ADMIN' ? 'admin-1' : null}, ${action},
            'SupplierCredential', ${targetId},
            ${JSON.stringify(after)}::jsonb)`;
}

/** The api's SUPPLIER_KEY_SET audit row of `sealed` replacing `prevId` (docs/04, D-120). */
export function setAudit(
  tx: Sql,
  id: string,
  sealed: SealedFixture,
  prevId: string | null,
  supplier = 'BUYPIN',
): Promise<void> {
  return keyAudit(tx, id, 'SUPPLIER_KEY_SET', {
    supplier,
    sealDigest: sealed.sealDigest,
    kid: sealed.kid,
    sealId: sealed.sealId,
    replacesId: prevId,
  });
}

export function insertCredential(
  tx: Sql,
  id: string,
  kind: 'SET' | 'REVOKE',
  prevId: string | null,
  sealed: SealedFixture | null,
): Promise<number> {
  return tx.$executeRaw`
    INSERT INTO "SupplierCredential"
      ("id", "supplier", "kind", "prevId", "kid", "sealId", "envelope", "sealDigest")
    VALUES (${id}, 'BUYPIN', ${kind}, ${prevId}, ${sealed?.kid ?? null}, ${sealed?.sealId ?? null},
            ${sealed?.envelope ?? null}, ${sealed?.sealDigest ?? null})`;
}

/** A SET row with its matching audit row; its id. */
export async function setKey(
  tx: Sql,
  prevId: string | null,
  sealed: SealedFixture = sealedFixture(),
): Promise<string> {
  const id = newCredentialId();
  await setAudit(tx, id, sealed, prevId);
  await insertCredential(tx, id, 'SET', prevId, sealed);
  return id;
}

/** A REVOKE row of `prevId` with its matching audit row; its id. */
export async function revokeKey(tx: Sql, prevId: string): Promise<string> {
  const id = newCredentialId();
  await keyAudit(tx, id, 'SUPPLIER_KEY_REVOKE', { supplier: 'BUYPIN', revokedId: prevId });
  await insertCredential(tx, id, 'REVOKE', prevId, null);
  return id;
}

export function insertCheck(
  tx: Sql,
  source: 'PANEL' | 'FILE',
  credentialId: string | null,
  status: string,
  last4: string | null,
): Promise<number> {
  return tx.$executeRaw`
    INSERT INTO "SupplierCredentialCheck" ("id", "supplier", "source", "credentialId", "status", "last4")
    VALUES (${newCredentialId()}, 'BUYPIN', ${source}, ${credentialId}, ${status}, ${last4})`;
}
