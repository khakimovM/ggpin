// The sealed supplier API key, envelope v1 (D-120, docs/04 «Taʼminotchi kalitlari»). The admin SPA
// seals the key the owner typed to the worker's pinned public key (seal-public-key.ts); the api
// stores the envelope and never can open it; only the worker holds the private key.
//
//   info  = "ggpin/supplier-key/v1|" + supplier + "|" + kid + "|" + sealId
//   key   = HKDF-SHA256(ikm = ECDH-P256(ephemeral, pinned), salt = epk bytes, info) -> AES-256-GCM
//   AAD   = info;  plaintext = 2-byte big-endian length || key (UTF-8) || zeros up to 520 bytes
//
// Every field has a fixed length, so the stored text has one length (SUPPLIER_ENVELOPE_TEXT_LENGTH)
// and says nothing about the key's length. The database checks the same shape (migration
// 20261218120000_supplier_credential).
import { z } from 'zod';
import { fromBase64Url } from './base64url';
import type { SupplierKeySupplier } from './supplier-key-format';

export const SUPPLIER_SEAL_VERSION = 1;
export const SUPPLIER_SEAL_ALG = 'ECDH-P256+HKDF-SHA256+A256GCM';
/** Length prefix + the longest key (512) fits; every plaintext is padded to this. */
export const SUPPLIER_SEAL_PLAINTEXT_BYTES = 520;
/** The plaintext and the 16-byte GCM tag. */
export const SUPPLIER_SEAL_CIPHERTEXT_BYTES = SUPPLIER_SEAL_PLAINTEXT_BYTES + 16;
export const SUPPLIER_SEAL_IV_BYTES = 12;
/** An uncompressed P-256 point: 0x04 || X || Y. */
export const SUPPLIER_SEAL_EPK_BYTES = 65;
/** `supplierEnvelopeText` of every v1 envelope has exactly this many characters. */
export const SUPPLIER_ENVELOPE_TEXT_LENGTH = 961;

const INFO_PREFIX = 'ggpin/supplier-key/v1';

/** The first 8 bytes of sha256(SPKI DER), lower-case hex: names the seal key pair. */
export const SupplierSealKidSchema = z.string().regex(/^[0-9a-f]{16}$/);
/** A random UUID v4 the browser draws per sealing; unique in the database (no replay). */
export const SupplierSealIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
/** sha256 (lower-case hex) of `supplierEnvelopeText`: the envelope's public name (audit, OTP). */
export const SupplierSealDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** Canonical base64url of exactly `bytes` bytes (no padding, zero unused bits). */
const exactBase64Url = (bytes: number) =>
  z
    .string()
    .length(Math.ceil((bytes * 4) / 3))
    .refine((text) => fromBase64Url(text)?.length === bytes, { message: `not ${bytes} bytes` });

export const SupplierKeyEnvelopeSchema = z.strictObject({
  v: z.literal(SUPPLIER_SEAL_VERSION),
  alg: z.literal(SUPPLIER_SEAL_ALG),
  kid: SupplierSealKidSchema,
  sealId: SupplierSealIdSchema,
  epk: exactBase64Url(SUPPLIER_SEAL_EPK_BYTES).refine((text) => fromBase64Url(text)?.[0] === 0x04, {
    message: 'not an uncompressed point',
  }),
  iv: exactBase64Url(SUPPLIER_SEAL_IV_BYTES),
  ct: exactBase64Url(SUPPLIER_SEAL_CIPHERTEXT_BYTES),
});
export type SupplierKeyEnvelope = z.infer<typeof SupplierKeyEnvelopeSchema>;

/** The HKDF info and the GCM AAD: binds the ciphertext to its supplier, seal key and seal id. */
export function supplierSealInfo(supplier: SupplierKeySupplier, kid: string, sealId: string) {
  return `${INFO_PREFIX}|${supplier}|${kid}|${sealId}`;
}

/** The stored text (`SupplierCredential.envelope`): JSON with the keys in this fixed order. */
export function supplierEnvelopeText(envelope: SupplierKeyEnvelope): string {
  const { v, alg, kid, sealId, epk, iv, ct } = envelope;
  return JSON.stringify({ v, alg, kid, sealId, epk, iv, ct });
}

const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** sha256 (lower-case hex) of UTF-8 `text`. Web Crypto: this runs in the admin SPA too. */
export async function sealSha256Hex(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return hex(await globalThis.crypto.subtle.digest('SHA-256', bytes));
}

/** `sealDigest`: the database recomputes the same value from the stored text and refuses others. */
export function supplierSealDigest(envelope: SupplierKeyEnvelope): Promise<string> {
  return sealSha256Hex(supplierEnvelopeText(envelope));
}

/** The first 8 hex of the digest: what the OTP message and the panel show side by side. */
export function supplierSealDigestShort(digest: string): string {
  return digest.slice(0, 8);
}
