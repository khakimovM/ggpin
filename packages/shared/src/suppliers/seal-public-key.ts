// The worker's supplier-key seal PUBLIC key, pinned in the code (D-120). Not a secret: the admin
// SPA bundles it at build time, so a compromised api can neither swap it nor read what is sealed.
// The owner makes the key pair on the server (deploy/vps/SECRETS-SUPPLIER-SEAL.md) and gives only
// the PUBLIC KEY block and its sha256 to the chat; the pair's private key never leaves the worker.
//
// PLACEHOLDER: null until the owner has made the pair. While it is null the feature is off: the
// SPA does not seal, the api refuses every envelope (SEAL_KEY_MISMATCH), the worker keeps using the
// BUYPIN_API_KEY_FILE key. Tests pass their own pair (`sealSupplierKey({ publicKey })`).
import { sealSha256Hex } from './supplier-key-envelope';
import { fromBase64Url } from './base64url';

export interface SupplierSealPublicKey {
  /** The SPKI DER as standard base64 (the body of the `-----BEGIN PUBLIC KEY-----` block). */
  readonly spkiBase64: string;
  /** sha256 of the SPKI DER, lower-case hex: what `openssl pkey -pubout -outform DER | sha256sum` prints. */
  readonly fingerprint: string;
  /** The first 16 hex of the fingerprint; named in every envelope. */
  readonly kid: string;
}

export const SUPPLIER_SEAL_PUBLIC_KEY: SupplierSealPublicKey | null = null;

/** Standard base64 (as in a PEM body, whitespace ignored) -> bytes; null when it is not base64. */
export function supplierSealSpkiBytes(spkiBase64: string): Uint8Array<ArrayBuffer> | null {
  const compact = spkiBase64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 !== 0) return null;
  const url = compact.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return fromBase64Url(url);
}

/** The fingerprint and kid of a SPKI public key, for pinning it and for checking a pin. */
export async function supplierSealPublicKeyOf(spkiBase64: string): Promise<SupplierSealPublicKey> {
  const bytes = supplierSealSpkiBytes(spkiBase64);
  if (bytes === null) throw new Error('the seal public key is not base64');
  const fingerprint = await sealSha256Hex(bytes);
  return { spkiBase64: spkiBase64.replace(/\s+/g, ''), fingerprint, kid: fingerprint.slice(0, 16) };
}
