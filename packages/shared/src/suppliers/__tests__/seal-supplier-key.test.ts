import { describe, expect, it } from 'vitest';
import { Buffer } from 'node:buffer';
import { fromBase64Url, toBase64Url } from '../base64url';
import { SUPPLIER_SEAL_PUBLIC_KEY, supplierSealPublicKeyOf } from '../seal-public-key';
import { SupplierSealError, sealSupplierKey, supplierSealPlaintext } from '../seal-supplier-key';
import {
  SUPPLIER_ENVELOPE_TEXT_LENGTH,
  SUPPLIER_SEAL_CIPHERTEXT_BYTES,
  sealSha256Hex,
  supplierEnvelopeText,
  supplierSealDigest,
  supplierSealDigestShort,
  type SupplierKeyEnvelope,
} from '../supplier-key-envelope';
import { openForTest, testSealPair } from './open-supplier-key';

// D-120 envelope v1: sealed in "the browser" (Web Crypto of Node here), opened by the test helper
// the way the worker will. Synthetic keys only.
const KEY = 'fake-buypin-key-for-seal-tests';
const SEAL_ID = '1b4e28ba-2fa1-4d2b-883f-0016d3cca427';

async function sealed(key = KEY) {
  const pair = await testSealPair();
  const envelope = await sealSupplierKey({ supplier: 'BUYPIN', key, publicKey: pair.publicKey });
  return { pair, envelope };
}

async function refused(work: Promise<unknown>): Promise<string> {
  return work.then(
    () => 'opened',
    (error: unknown) => (error instanceof Error ? error.name : 'unknown'),
  );
}

describe('sealSupplierKey', () => {
  it('round trip: the worker side opens exactly the key; the envelope names the pair', async () => {
    const { pair, envelope } = await sealed();
    expect(await openForTest(envelope, 'BUYPIN', pair.privateKey)).toBe(KEY);
    expect(envelope.kid).toBe(pair.publicKey.kid);
    expect(envelope.kid).toBe(pair.publicKey.fingerprint.slice(0, 16));
    expect(JSON.stringify(envelope)).not.toContain(KEY.slice(0, 8));
  });

  it('the AAD binds supplier, kid and sealId: any other one does not open', async () => {
    const { pair, envelope } = await sealed();
    expect(await refused(openForTest(envelope, 'MOOGOLD', pair.privateKey))).toBe('OperationError');
    const otherKid = { ...envelope, kid: '0123456789abcdef' };
    expect(await refused(openForTest(otherKid, 'BUYPIN', pair.privateKey))).toBe('OperationError');
    const otherSeal = { ...envelope, sealId: SEAL_ID };
    expect(await refused(openForTest(otherSeal, 'BUYPIN', pair.privateKey))).toBe('OperationError');
  });

  it('a changed ciphertext, iv or another valid ephemeral key does not open', async () => {
    const { pair, envelope } = await sealed();
    const ct = fromBase64Url(envelope.ct) ?? new Uint8Array(0);
    ct[10] = (ct[10] ?? 0) ^ 1;
    const flipped = { ...envelope, ct: toBase64Url(ct) };
    expect(await refused(openForTest(flipped, 'BUYPIN', pair.privateKey))).toBe('OperationError');
    const other = await sealed();
    const swapped: SupplierKeyEnvelope = { ...envelope, epk: other.envelope.epk };
    expect(await refused(openForTest(swapped, 'BUYPIN', pair.privateKey))).toBe('OperationError');
    const iv = { ...envelope, iv: other.envelope.iv };
    expect(await refused(openForTest(iv, 'BUYPIN', pair.privateKey))).toBe('OperationError');
    // A point that is not on the curve is refused before any decryption.
    const offCurve = new Uint8Array(65).fill(7);
    offCurve[0] = 4;
    const bad = { ...envelope, epk: toBase64Url(offCurve) };
    expect(await refused(openForTest(bad, 'BUYPIN', pair.privateKey))).not.toBe('opened');
  });

  it('the stored text has one length whatever the key length; ct is always 536 bytes', async () => {
    for (const key of ['k'.repeat(16), 'Z'.repeat(512), KEY]) {
      const { pair, envelope } = await sealed(key);
      expect(fromBase64Url(envelope.ct)?.length).toBe(SUPPLIER_SEAL_CIPHERTEXT_BYTES);
      expect(supplierEnvelopeText(envelope)).toHaveLength(SUPPLIER_ENVELOPE_TEXT_LENGTH);
      expect(await openForTest(envelope, 'BUYPIN', pair.privateKey)).toBe(key);
    }
  });

  it('two sealings of one key differ (fresh sealId, ephemeral key and iv)', async () => {
    const pair = await testSealPair();
    const seal = () => sealSupplierKey({ supplier: 'BUYPIN', key: KEY, publicKey: pair.publicKey });
    const [a, b] = await Promise.all([seal(), seal()]);
    expect(a.sealId).not.toBe(b.sealId);
    expect(a.epk).not.toBe(b.epk);
    expect(a.ct).not.toBe(b.ct);
    const fixed = await sealSupplierKey({
      supplier: 'BUYPIN',
      key: KEY,
      publicKey: pair.publicKey,
      sealId: SEAL_ID,
    });
    expect(fixed.sealId).toBe(SEAL_ID);
  });

  it('refuses a key that is no key, and a public key that does not match its pin', async () => {
    const pair = await testSealPair();
    const seal = (key: string, publicKey = pair.publicKey) =>
      sealSupplierKey({ supplier: 'BUYPIN', key, publicKey }).then(
        () => 'sealed',
        (error: unknown) => (error instanceof SupplierSealError ? error.code : 'other'),
      );
    for (const bad of [
      'short',
      'has a space inside it!!',
      'change-me-buypin-key-1',
      '<buypin key>',
    ]) {
      expect(await seal(bad)).toBe('KEY_FORMAT');
    }
    const wrongPrint = { ...pair.publicKey, fingerprint: '0'.repeat(64) };
    expect(await seal(KEY, wrongPrint)).toBe('SEAL_KEY');
    const wrongKid = { ...pair.publicKey, kid: 'ffffffffffffffff' };
    expect(await seal(KEY, wrongKid)).toBe('SEAL_KEY');
    expect(await seal(KEY, { ...pair.publicKey, spkiBase64: '***' })).toBe('SEAL_KEY');
    // Base64 of bytes that are no SPKI, pinned with its own (matching) fingerprint.
    const junk = await supplierSealPublicKeyOf(Buffer.from('not a key at all').toString('base64'));
    expect(await seal(KEY, junk)).toBe('SEAL_KEY');
  });

  it('the plaintext is the length prefix, the key and zeros', () => {
    const plain = supplierSealPlaintext('abcd'.repeat(4));
    expect(plain).toHaveLength(520);
    expect([plain[0], plain[1]]).toEqual([0, 16]);
    expect(plain.subarray(18).every((byte) => byte === 0)).toBe(true);
    expect(() => supplierSealPlaintext('x'.repeat(519))).toThrow(SupplierSealError);
  });

  it('the digest is sha256 of the stored text; the short form is its first 8 hex', async () => {
    const { envelope } = await sealed();
    const digest = await supplierSealDigest(envelope);
    expect(digest).toBe(await sealSha256Hex(supplierEnvelopeText(envelope)));
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(supplierSealDigestShort(digest)).toBe(digest.slice(0, 8));
    // The fixed key order: a parsed and re-ordered object gives the same text.
    const { ct, iv, epk, sealId, kid, alg, v } = envelope;
    expect(supplierEnvelopeText({ ct, iv, epk, sealId, kid, alg, v })).toBe(
      supplierEnvelopeText(envelope),
    );
  });

  it('the pinned public key is null (feature off) or consistent with its fingerprint', async () => {
    const pin = SUPPLIER_SEAL_PUBLIC_KEY;
    const derived = pin === null ? null : await supplierSealPublicKeyOf(pin.spkiBase64);
    expect(derived).toEqual(pin);
    await expect(supplierSealPublicKeyOf('***')).rejects.toThrow('not base64');
  });
});
