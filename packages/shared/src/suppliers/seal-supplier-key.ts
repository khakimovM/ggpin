// Seals a supplier API key in the browser (D-120, envelope v1 in supplier-key-envelope.ts). Only
// sealing lives in this package: opening needs the worker's private key and is apps/worker's code.
// Web Crypto only (ECDH P-256, HKDF-SHA-256, AES-256-GCM): every current browser and Node have it.
import { toBase64Url } from './base64url';
import type { SupplierSealPublicKey } from './seal-public-key';
import { supplierSealSpkiBytes } from './seal-public-key';
import {
  SUPPLIER_SEAL_ALG,
  SUPPLIER_SEAL_IV_BYTES,
  SUPPLIER_SEAL_PLAINTEXT_BYTES,
  SUPPLIER_SEAL_VERSION,
  SupplierKeyEnvelopeSchema,
  sealSha256Hex,
  supplierSealInfo,
  type SupplierKeyEnvelope,
} from './supplier-key-envelope';
import { supplierKeyProblem, type SupplierKeySupplier } from './supplier-key-format';

/** Why a key was not sealed; the message never holds the key. */
export class SupplierSealError extends Error {
  constructor(
    readonly code: 'KEY_FORMAT' | 'SEAL_KEY',
    message: string,
  ) {
    super(message);
    this.name = 'SupplierSealError';
  }
}

export interface SealSupplierKeyInput {
  readonly supplier: SupplierKeySupplier;
  /** The key as the owner typed it (trimmed by the caller's form); forgotten by the caller after. */
  readonly key: string;
  /** The pinned key (SUPPLIER_SEAL_PUBLIC_KEY), or a test pair outside production builds. */
  readonly publicKey: SupplierSealPublicKey;
  /** Only tests fix it; otherwise a fresh random UUID v4. */
  readonly sealId?: string;
}

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;
const encode = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

/** 2-byte big-endian length || key || zeros, always SUPPLIER_SEAL_PLAINTEXT_BYTES long. */
export function supplierSealPlaintext(key: string): Uint8Array<ArrayBuffer> {
  const bytes = encode(key);
  const out = new Uint8Array(SUPPLIER_SEAL_PLAINTEXT_BYTES);
  if (bytes.length + 2 > out.length) throw new SupplierSealError('KEY_FORMAT', 'key too long');
  out[0] = bytes.length >> 8;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  bytes.fill(0);
  return out;
}

async function recipientKey(publicKey: SupplierSealPublicKey): Promise<CryptoKey> {
  const spki = supplierSealSpkiBytes(publicKey.spkiBase64);
  if (spki === null || !/^[0-9a-f]{16}$/.test(publicKey.kid)) {
    throw new SupplierSealError('SEAL_KEY', 'the seal public key is malformed');
  }
  const fingerprint = await sealSha256Hex(spki);
  if (fingerprint !== publicKey.fingerprint || !fingerprint.startsWith(publicKey.kid)) {
    throw new SupplierSealError('SEAL_KEY', 'the seal public key does not match its fingerprint');
  }
  try {
    return await subtle().importKey('spki', spki, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  } catch {
    throw new SupplierSealError('SEAL_KEY', 'the seal public key is not a P-256 key');
  }
}

/** The envelope of `key` for `supplier`; throws SupplierSealError, never with the key inside. */
export async function sealSupplierKey(input: SealSupplierKeyInput): Promise<SupplierKeyEnvelope> {
  const problem = supplierKeyProblem(input.key);
  if (problem !== null) throw new SupplierSealError('KEY_FORMAT', `the key ${problem}`);
  const recipient = await recipientKey(input.publicKey);
  const sealId = input.sealId ?? globalThis.crypto.randomUUID();
  const kid = input.publicKey.kid;
  // The ephemeral private key is not extractable (its public half always is, Web Crypto spec).
  const ephemeral = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, [
    'deriveBits',
  ]);
  const epk = new Uint8Array(await subtle().exportKey('raw', ephemeral.publicKey));
  const shared = await subtle().deriveBits(
    { name: 'ECDH', public: recipient },
    ephemeral.privateKey,
    256,
  );
  let ikm: CryptoKey;
  try {
    ikm = await subtle().importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  } finally {
    // The raw ECDH secret is the whole seal: wipe our copy once the HKDF key holds it.
    new Uint8Array(shared).fill(0);
  }
  const info = encode(supplierSealInfo(input.supplier, kid, sealId));
  const aes = await subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: epk, info },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(SUPPLIER_SEAL_IV_BYTES));
  const plaintext = supplierSealPlaintext(input.key);
  try {
    const ct = await subtle().encrypt(
      { name: 'AES-GCM', iv, additionalData: info },
      aes,
      plaintext,
    );
    return SupplierKeyEnvelopeSchema.parse({
      v: SUPPLIER_SEAL_VERSION,
      alg: SUPPLIER_SEAL_ALG,
      kid,
      sealId,
      epk: toBase64Url(epk),
      iv: toBase64Url(iv),
      ct: toBase64Url(new Uint8Array(ct)),
    });
  } finally {
    plaintext.fill(0);
  }
}
