import { describe, expect, it } from 'vitest';
import { isAuditSecretKey } from '../../admin/admin-audit-keys';
import { adminConfirmationCanonical } from '../../admin/admin-confirm-schemas';
import { fromBase64Url, toBase64Url } from '../base64url';
import { sealSupplierKey } from '../seal-supplier-key';
import {
  AdminSupplierKeyHistoryResponseSchema,
  AdminSupplierKeyRevokeBodySchema,
  AdminSupplierKeyRevokeResponseSchema,
  AdminSupplierKeySetBodySchema,
  AdminSupplierKeySetResponseSchema,
  AdminSupplierKeysResponseSchema,
} from '../supplier-key-admin-schemas';
import {
  SUPPLIER_KEY_PERMISSION_ROWS,
  SupplierKeyRevokeConfirmationSchema,
  SupplierKeySetConfirmationSchema,
  supplierKeyConfirmationCanonical,
  supplierKeyHeadFlag,
} from '../supplier-key-confirm';
import { SupplierKeyEnvelopeSchema, type SupplierKeyEnvelope } from '../supplier-key-envelope';
import { supplierKeyLast4, supplierKeyProblem } from '../supplier-key-format';
import { testSealPair } from './open-supplier-key';

const DIGEST = 'a'.repeat(64);
const AT = '2026-12-18T10:00:00.000Z';
const ok = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

async function envelope(): Promise<SupplierKeyEnvelope> {
  const { publicKey } = await testSealPair();
  return sealSupplierKey({ supplier: 'BUYPIN', key: 'k'.repeat(32), publicKey });
}

describe('supplierKeyProblem (the rule the worker applies to its file key too)', () => {
  it('accepts 16..512 printable ASCII; refuses placeholders, spaces, non-ASCII, lengths', () => {
    expect(supplierKeyProblem('a'.repeat(16))).toBeNull();
    expect(supplierKeyProblem('~'.repeat(512))).toBeNull();
    expect(supplierKeyProblem('a'.repeat(15))).toBe('has a wrong length');
    expect(supplierKeyProblem('a'.repeat(513))).toBe('has a wrong length');
    expect(supplierKeyProblem('abcdefgh ijklmnop')).toMatch(/printable ASCII/);
    expect(supplierKeyProblem('abcdefghijklmnopö')).toMatch(/printable ASCII/);
    expect(supplierKeyProblem('change-me-abcdefghijkl')).toMatch(/placeholder/);
    expect(supplierKeyProblem('<the buypin key here>')).toMatch(/placeholder/);
  });

  it('last 4 only of a valid key', () => {
    expect(supplierKeyLast4('0123456789abcdefWXYZ')).toBe('WXYZ');
    expect(supplierKeyLast4('short')).toBeNull();
  });
});

describe('base64url', () => {
  it('round trips every length and refuses non-canonical text', () => {
    for (let n = 0; n < 40; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff);
      expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes);
    }
    expect(fromBase64Url('AQ')).toEqual(Uint8Array.of(1));
    expect(fromBase64Url('AR')).toBeNull(); // unused bits set
    expect(fromBase64Url('A')).toBeNull();
    expect(fromBase64Url('A+==')).toBeNull();
  });
});

describe('SupplierKeyEnvelopeSchema', () => {
  it('takes a sealed envelope; refuses every field out of shape', async () => {
    const good = await envelope();
    expect(ok(SupplierKeyEnvelopeSchema, good)).toBe(true);
    const bad: Record<string, unknown>[] = [
      { ...good, v: 2 },
      { ...good, alg: 'RSA-OAEP' },
      { ...good, kid: good.kid.toUpperCase() + 'X' },
      { ...good, kid: 'ABCDEF0123456789' },
      { ...good, sealId: '1b4e28ba-2fa1-11d2-883f-0016d3cca427' }, // v1, not v4
      { ...good, iv: good.iv.slice(1) },
      { ...good, ct: `${good.ct.slice(0, -1)}B` }, // unused bits set
      { ...good, ct: good.ct.slice(4) },
      { ...good, epk: toBase64Url(new Uint8Array(65).fill(2)) }, // compressed-point prefix
      { ...good, extra: 1 },
    ];
    for (const value of bad) expect(ok(SupplierKeyEnvelopeSchema, value)).toBe(false);
    expect(fromBase64Url(good.epk)?.[0]).toBe(4);
  });
});

describe('admin bodies and responses', () => {
  it('set: envelope, replacesId (null = none yet), reason; never anything else', async () => {
    const body = { envelope: await envelope(), replacesId: null, reason: 'Yangi BuyPin kaliti' };
    expect(ok(AdminSupplierKeySetBodySchema, body)).toBe(true);
    expect(ok(AdminSupplierKeySetBodySchema, { ...body, replacesId: 'cred_1' })).toBe(true);
    expect(ok(AdminSupplierKeySetBodySchema, { ...body, key: 'plain' })).toBe(false);
    expect(ok(AdminSupplierKeySetBodySchema, { ...body, reason: '' })).toBe(false);
    const { replacesId: _omit, ...noReplaces } = body;
    expect(ok(AdminSupplierKeySetBodySchema, noReplaces)).toBe(false);
    const otp = { challengeId: 'f'.repeat(32), code: '123456' };
    expect(ok(AdminSupplierKeyRevokeBodySchema, { reason: 'Kalit sizdi', otp })).toBe(true);
    expect(ok(AdminSupplierKeyRevokeBodySchema, { otp })).toBe(false);
  });

  it('responses never carry an envelope', async () => {
    const key = { id: 'cred_1', supplier: 'BUYPIN', createdAt: AT };
    const set = { key, auditId: 'cred_1', applied: true };
    expect(ok(AdminSupplierKeySetResponseSchema, set)).toBe(true);
    const leaked = { ...set, key: { ...key, envelope: await envelope() } };
    expect(ok(AdminSupplierKeySetResponseSchema, leaked)).toBe(false);
    const revoke = { supplier: 'BUYPIN', revokedId: 'cred_1', auditId: null, applied: false };
    expect(ok(AdminSupplierKeyRevokeResponseSchema, revoke)).toBe(true);
    const head = {
      id: 'cred_2',
      kind: 'SET',
      createdAt: AT,
      createdBy: { id: 'adm_1', name: 'Ega' },
      reason: 'Almashtirish',
    };
    const history = [{ ...head, prevId: 'cred_1', kid: '0123456789abcdef', sealDigest: DIGEST }];
    expect(ok(AdminSupplierKeyHistoryResponseSchema, history)).toBe(true);
    const withEnvelope = [{ ...history[0], envelope: 'x' }];
    expect(ok(AdminSupplierKeyHistoryResponseSchema, withEnvelope)).toBe(false);
    const worker = {
      source: 'PANEL',
      credentialId: 'cred_2',
      status: 'OK',
      last4: 'WXYZ',
      checkedAt: AT,
    };
    const list = {
      seal: null,
      items: [{ supplier: 'BUYPIN', name: 'BuyPin', state: 'ACTIVE', head, worker }],
    };
    expect(ok(AdminSupplierKeysResponseSchema, list)).toBe(true);
    const fiveChars = {
      ...list,
      items: [{ ...list.items[0], worker: { ...worker, last4: 'VWXYZ' } }],
    };
    expect(ok(AdminSupplierKeysResponseSchema, fiveChars)).toBe(false);
  });
});

describe('step-up code of the two writes', () => {
  it('binds supplier, the envelope digest and the head it replaces; canonical = the admin one', () => {
    const set = {
      action: 'suppliers.keySet',
      supplier: 'BUYPIN',
      sealDigest: DIGEST,
      replacesId: null,
    };
    expect(ok(SupplierKeySetConfirmationSchema, set)).toBe(true);
    expect(ok(SupplierKeySetConfirmationSchema, { ...set, supplier: 'MOOGOLD' })).toBe(false);
    expect(ok(SupplierKeySetConfirmationSchema, { ...set, sealDigest: 'A'.repeat(64) })).toBe(
      false,
    );
    const parsed = SupplierKeySetConfirmationSchema.parse(set);
    expect(supplierKeyConfirmationCanonical(parsed)).toBe(
      '{"action":"suppliers.keySet","replacesId":null,"sealDigest":"' +
        DIGEST +
        '","supplier":"BUYPIN"}',
    );
    const revoke = SupplierKeyRevokeConfirmationSchema.parse({
      supplier: 'BUYPIN',
      credentialId: 'cred_1',
      action: 'suppliers.keyRevoke',
    });
    expect(supplierKeyConfirmationCanonical(revoke)).toBe(
      '{"action":"suppliers.keyRevoke","credentialId":"cred_1","supplier":"BUYPIN"}',
    );
    // The same function the admin union uses, so wiring the two actions in changes no binding.
    const fx = { action: 'fx.jumpLimit', maxJumpBps: 2500 } as const;
    expect(adminConfirmationCanonical(fx)).toBe('{"action":"fx.jumpLimit","maxJumpBps":2500}');
    expect([supplierKeyHeadFlag(null), supplierKeyHeadFlag('cred_9')]).toEqual([
      'supplierKeyHead:none',
      'supplierKeyHead:cred_9',
    ]);
  });

  it('matrix rows: OWNER only, both writes always ask for the code, routes under /admin/', () => {
    const rows = Object.entries(SUPPLIER_KEY_PERMISSION_ROWS);
    expect(rows.map(([key]) => key)).toEqual([
      'suppliers.keysRead',
      'suppliers.keySet',
      'suppliers.keyRevoke',
    ]);
    for (const [, row] of rows) {
      expect(row.roles).toEqual(['OWNER']);
      expect(row.otp).toBe(row.write ? 'ALWAYS' : 'NEVER');
      for (const route of row.routes) expect(route.path.startsWith('/admin/suppliers/')).toBe(true);
    }
    expect(rows.flatMap(([, row]) => row.auditActions)).toEqual([
      'SUPPLIER_KEY_SET',
      'SUPPLIER_KEY_REVOKE',
    ]);
  });
});

describe('audit keys the writers will put in after (docs/03)', () => {
  it('shows the public names of a key, hides an envelope', () => {
    for (const key of ['supplier', 'sealDigest', 'kid', 'sealId', 'replacesId', 'revokedId']) {
      expect(isAuditSecretKey(key), key).toBe(false);
    }
    expect(isAuditSecretKey('envelope')).toBe(true);
  });
});
