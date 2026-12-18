// TEST ONLY (excluded from the build, tsconfig.build.json): opens an envelope with a test pair, the
// way the worker will (apps/worker, D-120), so the shared tests can prove a round trip. Opening is
// never part of @repo/shared: the api and the SPAs must not be able to call it.
import { Buffer } from 'node:buffer';
import { fromBase64Url } from '../base64url';
import { supplierSealPublicKeyOf, type SupplierSealPublicKey } from '../seal-public-key';
import { supplierSealInfo, type SupplierKeyEnvelope } from '../supplier-key-envelope';
import type { SupplierKeySupplier } from '../supplier-key-format';

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;
const P256 = { name: 'ECDH', namedCurve: 'P-256' } as const;

export interface TestSealPair {
  readonly publicKey: SupplierSealPublicKey;
  readonly privateKey: CryptoKey;
}

export async function testSealPair(): Promise<TestSealPair> {
  const pair = await subtle().generateKey(P256, true, ['deriveBits']);
  const spki = Buffer.from(await subtle().exportKey('spki', pair.publicKey)).toString('base64');
  return { publicKey: await supplierSealPublicKeyOf(spki), privateKey: pair.privateKey };
}

function bytesOf(text: string): Uint8Array<ArrayBuffer> {
  const bytes = fromBase64Url(text);
  if (bytes === null) throw new Error('not base64url');
  return bytes;
}

/**
 * The key inside `envelope`, opened for `supplier` (a string, so a test can name another supplier
 * than the one it was sealed for). Throws on any mismatch, like the worker.
 */
export async function openForTest(
  envelope: SupplierKeyEnvelope,
  supplier: string,
  privateKey: CryptoKey,
): Promise<string> {
  const epk = bytesOf(envelope.epk);
  const peer = await subtle().importKey('raw', epk, P256, false, []);
  const shared = await subtle().deriveBits({ name: 'ECDH', public: peer }, privateKey, 256);
  const ikm = await subtle().importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const info = new TextEncoder().encode(
    supplierSealInfo(supplier as SupplierKeySupplier, envelope.kid, envelope.sealId),
  );
  const aes = await subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: epk, info },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const plain = new Uint8Array(
    await subtle().decrypt(
      { name: 'AES-GCM', iv: bytesOf(envelope.iv), additionalData: info },
      aes,
      bytesOf(envelope.ct),
    ),
  );
  const length = ((plain[0] ?? 0) << 8) | (plain[1] ?? 0);
  if (plain.subarray(2 + length).some((byte) => byte !== 0)) throw new Error('bad padding');
  return new TextDecoder().decode(plain.subarray(2, 2 + length));
}
