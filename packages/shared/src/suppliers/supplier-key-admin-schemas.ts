// `/api/v1/admin/suppliers/*` (docs/04 «Taʼminotchi kalitlari», D-120): the owner adds, replaces
// and revokes a supplier's API key from the panel. The key travels only sealed (envelope v1); no
// response and no audit row ever carries the envelope, only its digest.
import { z } from 'zod';
import { ResourceIdSchema } from '../common-schemas';
import {
  AdminOtpAnswerSchema,
  AdminReasonSchema,
  IsoDateTimeSchema,
  adminActionResultShape,
  adminPageQueryShape,
  adminStateResultShape,
} from '../admin/admin-common-schemas';
import {
  SupplierKeyEnvelopeSchema,
  SupplierSealDigestSchema,
  SupplierSealKidSchema,
} from './supplier-key-envelope';
import { SUPPLIER_KEY_SUPPLIERS } from './supplier-key-format';

export const SupplierKeySupplierSchema = z.enum(SUPPLIER_KEY_SUPPLIERS);

/** A chain row: SET puts a key in force, REVOKE takes it out (and the file key stays out). */
export const SUPPLIER_KEY_KINDS = ['SET', 'REVOKE'] as const;
/** ACTIVE: the head is SET; REVOKED: the head is REVOKE; NONE: no panel row yet (file key rules). */
export const SUPPLIER_KEY_STATES = ['ACTIVE', 'REVOKED', 'NONE'] as const;
/** Where the worker's key came from: a panel row or BUYPIN_API_KEY_FILE. */
export const SUPPLIER_KEY_SOURCES = ['PANEL', 'FILE'] as const;
/**
 * The worker's verdict on the key it applied (SupplierCredentialCheck.status): OK (the supplier
 * took it), REJECTED (401/403), DECRYPT_FAILED (the envelope did not open), INVALID (opened, but
 * not a key by supplierKeyProblem or the same text as another secret), UNREACHABLE (no answer),
 * DRY_RUN (applied, no request made).
 */
export const SUPPLIER_KEY_CHECK_STATUSES = [
  'OK',
  'REJECTED',
  'DECRYPT_FAILED',
  'INVALID',
  'UNREACHABLE',
  'DRY_RUN',
] as const;
/** The statuses of a key that did not open or is no key: no last 4 characters are kept. */
export const SUPPLIER_KEY_CHECK_NO_LAST4 = ['DECRYPT_FAILED', 'INVALID'] as const;

/** AuditLog of each chain row: `targetType` and `targetId` = the row's id = the audit row's id. */
export const SUPPLIER_KEY_AUDIT_ACTIONS = Object.freeze({
  SET: 'SUPPLIER_KEY_SET',
  REVOKE: 'SUPPLIER_KEY_REVOKE',
} as const);
export const SUPPLIER_KEY_AUDIT_TARGET = 'SupplierCredential';

const AdminRefSchema = z.strictObject({ id: ResourceIdSchema, name: z.string() });

export const AdminSupplierKeyHeadSchema = z.strictObject({
  id: ResourceIdSchema,
  kind: z.enum(SUPPLIER_KEY_KINDS),
  createdAt: IsoDateTimeSchema,
  createdBy: AdminRefSchema,
  reason: z.string(),
});

export const AdminSupplierKeyWorkerSchema = z.strictObject({
  source: z.enum(SUPPLIER_KEY_SOURCES),
  /** The panel row the worker applied (null for the file key): equal to `head.id` once applied. */
  credentialId: ResourceIdSchema.nullable(),
  status: z.enum(SUPPLIER_KEY_CHECK_STATUSES),
  /** Computed by the worker after opening; null when the key did not open or is no key. */
  last4: z.string().length(4).nullable(),
  checkedAt: IsoDateTimeSchema,
});

/** `GET /admin/suppliers/keys` (OWNER). */
export const AdminSupplierKeysResponseSchema = z.strictObject({
  /** The pinned seal key; null: the feature is off (no pair made yet), nothing can be sealed. */
  seal: z
    .strictObject({ kid: SupplierSealKidSchema, fingerprint: z.string().regex(/^[0-9a-f]{64}$/) })
    .nullable(),
  items: z.array(
    z.strictObject({
      supplier: SupplierKeySupplierSchema,
      name: z.string().min(1).max(64),
      state: z.enum(SUPPLIER_KEY_STATES),
      head: AdminSupplierKeyHeadSchema.nullable(),
      /** The worker's newest check; null: none yet. */
      worker: AdminSupplierKeyWorkerSchema.nullable(),
    }),
  ),
});
export type AdminSupplierKeysResponse = z.infer<typeof AdminSupplierKeysResponseSchema>;

export const AdminSupplierKeyHistoryQuerySchema = z.strictObject({ ...adminPageQueryShape });

/** `GET /admin/suppliers/:supplier/keys/history` (OWNER): newest first, never the envelope. */
export const AdminSupplierKeyHistoryResponseSchema = z.array(
  AdminSupplierKeyHeadSchema.extend({
    prevId: ResourceIdSchema.nullable(),
    /** SET only; null for REVOKE. */
    kid: SupplierSealKidSchema.nullable(),
    sealDigest: SupplierSealDigestSchema.nullable(),
  }),
);
export type AdminSupplierKeyHistoryResponse = z.infer<typeof AdminSupplierKeyHistoryResponseSchema>;

/**
 * `POST /admin/suppliers/:supplier/keys` (OWNER, always the code). `replacesId`: the head the owner
 * saw (null: none yet); another head now is `409 SUPPLIER_KEY_CHANGED`.
 */
export const AdminSupplierKeySetBodySchema = z.strictObject({
  envelope: SupplierKeyEnvelopeSchema,
  replacesId: ResourceIdSchema.nullable(),
  reason: AdminReasonSchema,
  otp: AdminOtpAnswerSchema.optional(),
});
export type AdminSupplierKeySetBody = z.infer<typeof AdminSupplierKeySetBodySchema>;

export const AdminSupplierKeySetResponseSchema = z.strictObject({
  key: z.strictObject({
    id: ResourceIdSchema,
    supplier: SupplierKeySupplierSchema,
    createdAt: IsoDateTimeSchema,
  }),
  ...adminActionResultShape,
});
export type AdminSupplierKeySetResponse = z.infer<typeof AdminSupplierKeySetResponseSchema>;

/** `POST /admin/suppliers/:supplier/keys/:id/revoke` (OWNER, always the code). */
export const AdminSupplierKeyRevokeBodySchema = z.strictObject({
  reason: AdminReasonSchema,
  otp: AdminOtpAnswerSchema.optional(),
});
export type AdminSupplierKeyRevokeBody = z.infer<typeof AdminSupplierKeyRevokeBodySchema>;

/** Revoking a key that is revoked already writes nothing (`applied: false`, `auditId: null`). */
export const AdminSupplierKeyRevokeResponseSchema = z.strictObject({
  supplier: SupplierKeySupplierSchema,
  revokedId: ResourceIdSchema,
  ...adminStateResultShape,
});
export type AdminSupplierKeyRevokeResponse = z.infer<typeof AdminSupplierKeyRevokeResponseSchema>;
