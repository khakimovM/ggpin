// The step-up code and the role matrix rows of the supplier key writes (D-120). They are complete
// here but NOT yet in the shared registries (ADMIN_PERMISSION_KEYS / ADMIN_PERMISSIONS,
// ADMIN_OTP_PERMISSIONS, ADMIN_KEYED_WRITE_PERMISSIONS, ADMIN_AUDIT_ACTIONS,
// AdminConfirmationBodySchema): every one of those is mirrored by a compile-time or a test check in
// apps/api (served routes, void targets) and apps/admin (idempotency kinds), so the api slice and
// the panel slice add them in the same change that serves them.
import { z } from 'zod';
import { ResourceIdSchema } from '../common-schemas';
import type { AdminRole } from '../admin/admin-roles';
import { adminCanonicalJson } from '../admin/admin-confirm-schemas';
import { SUPPLIER_KEY_AUDIT_ACTIONS } from './supplier-key-admin-schemas';
import { SupplierSealDigestSchema } from './supplier-key-envelope';
import { SUPPLIER_KEY_SUPPLIERS } from './supplier-key-format';

const SupplierSchema = z.enum(SUPPLIER_KEY_SUPPLIERS);

/**
 * `POST /admin/confirmations` for a new key: bound to the supplier, the envelope's digest (another
 * envelope after the code was issued is CODE_INVALID) and the head it replaces (null: none yet).
 */
export const SupplierKeySetConfirmationSchema = z.strictObject({
  action: z.literal('suppliers.keySet'),
  supplier: SupplierSchema,
  sealDigest: SupplierSealDigestSchema,
  replacesId: ResourceIdSchema.nullable(),
});
export type SupplierKeySetConfirmation = z.infer<typeof SupplierKeySetConfirmationSchema>;

/** `POST /admin/confirmations` for a revoke: the supplier and the SET row taken out of force. */
export const SupplierKeyRevokeConfirmationSchema = z.strictObject({
  action: z.literal('suppliers.keyRevoke'),
  supplier: SupplierSchema,
  credentialId: ResourceIdSchema,
});
export type SupplierKeyRevokeConfirmation = z.infer<typeof SupplierKeyRevokeConfirmationSchema>;

export type SupplierKeyConfirmation = SupplierKeySetConfirmation | SupplierKeyRevokeConfirmation;

/**
 * The server flag both codes are also bound to: the supplier's head row when the code is issued.
 * Any change of the chain between the code and its use makes the code CODE_INVALID.
 */
export function supplierKeyHeadFlag(headId: string | null): string {
  return `supplierKeyHead:${headId ?? 'none'}`;
}

/** The same text `adminConfirmationCanonical` gives once the two actions are in its union. */
export function supplierKeyConfirmationCanonical(body: SupplierKeyConfirmation): string {
  return adminCanonicalJson(body);
}

const OWNER: readonly AdminRole[] = Object.freeze(['OWNER']);

/** The routes of the three permissions (below `/api/v1`, Nest `:param` form). */
export const SUPPLIER_KEY_ROUTES = Object.freeze({
  list: { method: 'GET', path: '/admin/suppliers/keys' },
  history: { method: 'GET', path: '/admin/suppliers/:supplier/keys/history' },
  set: { method: 'POST', path: '/admin/suppliers/:supplier/keys' },
  revoke: { method: 'POST', path: '/admin/suppliers/:supplier/keys/:id/revoke' },
} as const);

/**
 * The matrix rows, OWNER only (Q5): OPERATOR and SUPPORT get 404 like any route they may not use.
 * Both writes need the code every time (ALWAYS) and take an Idempotency-Key.
 */
export const SUPPLIER_KEY_PERMISSION_ROWS = Object.freeze({
  'suppliers.keysRead': {
    roles: OWNER,
    write: false,
    otp: 'NEVER',
    auditActions: [],
    routes: [SUPPLIER_KEY_ROUTES.list, SUPPLIER_KEY_ROUTES.history],
  },
  'suppliers.keySet': {
    roles: OWNER,
    write: true,
    otp: 'ALWAYS',
    auditActions: [SUPPLIER_KEY_AUDIT_ACTIONS.SET],
    routes: [SUPPLIER_KEY_ROUTES.set],
  },
  'suppliers.keyRevoke': {
    roles: OWNER,
    write: true,
    otp: 'ALWAYS',
    auditActions: [SUPPLIER_KEY_AUDIT_ACTIONS.REVOKE],
    routes: [SUPPLIER_KEY_ROUTES.revoke],
  },
} as const);
export type SupplierKeyPermission = keyof typeof SUPPLIER_KEY_PERMISSION_ROWS;
