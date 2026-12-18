// `AuditLog.action` values written by the admin panel (phase 9). Where the owner CLI already
// writes the same action, the name is the CLI's, byte for byte, so one filter finds both and the
// DB guards keyed on an action name (e.g. `ORDER_REVIEW_RESOLVE`, docs/06) keep working:
//   main:  WALLET_ADJUST, PAYMENT_REVERSE (modules/wallet/wallet-admin.replay.ts), USER_UNFREEZE
//          (wallet-unfreeze.service.ts), REVIEW_CREDIT (payments/review-credit.service.ts),
//          CARD_PAUSE, CARD_RESUME (card-pause.repository.ts), CARD_LIMIT, CARD_RETIRE,
//          CARD_RETIRE_EMERGENCY (card-admin.service.ts);
//   phase 5 (feat/p5-stars-order): ORDER_RETRY, ORDER_REVIEW_RESOLVE
//          (modules/orders/admin/order-admin.repository.ts), FX_SET (fx-admin.repository.ts).
import { z } from 'zod';

export const ADMIN_AUDIT_ACTIONS = [
  // session (D-63 (9): every login is audited and announced)
  'ADMIN_LOGIN',
  'ADMIN_LOGOUT',
  // orders
  'ORDER_NOTE',
  'ORDER_RETRY',
  'ORDER_REVIEW_RESOLVE',
  'ORDER_CANCEL',
  'ORDER_FAIL_REFUND',
  'ORDER_REFUND',
  // users
  'USER_NOTE',
  'USER_BLOCK',
  'USER_UNBLOCK',
  'USER_FREEZE',
  'USER_UNFREEZE',
  'USER_SESSIONS_REVOKE',
  'WALLET_ADJUST',
  // a full phone shown to an admin (K15 A-3: a GET writes it, one row per admin, user and day)
  'USER_PHONE_VIEW',
  // payments and receiving cards
  'REVIEW_CREDIT',
  'PAYMENT_REVERSE',
  'CARD_PAUSE',
  'CARD_RESUME',
  'CARD_LIMIT',
  'CARD_RETIRE',
  'CARD_RETIRE_EMERGENCY',
  // a bank message's raw text shown to an admin (K15 A-3: one row per admin, message and day)
  'BANK_MESSAGE_RAW_VIEW',
  // catalog
  'CATEGORY_UPDATE',
  'PRODUCT_UPDATE',
  'PRODUCT_REORDER',
  // one markup for every formula package of a product
  'PRODUCT_MARKUP',
  'SKU_CREATE',
  'SKU_UPDATE',
  'ROUTE_UPDATE',
  // a catalog picture uploaded (D-105; the same file again writes nothing)
  'MEDIA_UPLOAD',
  // broadcasts (D-72 (11), D-106)
  'BROADCAST_CREATE',
  'BROADCAST_UPDATE',
  'BROADCAST_TEST',
  'BROADCAST_SEND',
  'BROADCAST_CANCEL',
  // store banners (docs/04 «Bannerlar»)
  'BANNER_CREATE',
  'BANNER_UPDATE',
  'BANNER_DELETE',
  // settings
  'FX_SET',
  // the 24 h jump limit of the live TON rate (docs/04 «Sozlamalar va kurs»)
  'FX_JUMP_LIMIT',
  // admins
  'ADMIN_CREATE',
  'ADMIN_UPDATE',
  'ADMIN_SESSIONS_REVOKE',
  'ADMIN_SESSION_REVOKE',
  // infra and audit
  'QUEUE_JOB_RETRY',
  'AUDIT_EXPORT',
  // the tombstone of a voided Idempotency-Key (9-B SA-1, `POST /admin/write-keys/void`)
  'IDEMPOTENCY_VOID',
] as const;

export const AdminAuditActionSchema = z.enum(ADMIN_AUDIT_ACTIONS);
export type AdminAuditAction = z.infer<typeof AdminAuditActionSchema>;

/**
 * Actions that exist in the audit log but are never written by the panel: owner-CLI-only ones
 * (`CARD_ADD` needs the full card number, D-63 (6); the review closings) and the system's own.
 * The audit-log screen still shows and filters them.
 */
export const NON_PANEL_AUDIT_ACTIONS = [
  'CARD_ADD',
  'REVIEW_IGNORE',
  'REVIEW_RETURNED_OFFLINE',
  'REVIEW_ACCEPT_CHAIN',
  'CARD_RETIRE_DRAINED',
  'PAYMENT_RECONCILE',
  // The restore quarantine and the restore delivery (owner CLI, owner decision 2026-12-04).
  'ORDER_RESTORE_QUARANTINE',
  'ORDER_RESTORE_DELIVER',
  // Games added switched off (`catalog-games`, D-108): the panel cannot create a product.
  'CATEGORY_CREATE',
  'PRODUCT_CREATE',
] as const;

/**
 * The `action` filter of `GET /admin/audit-log`: any upper-case action name, not only the known
 * ones, so a row written by a newer CLI or worker can still be found.
 */
export const AuditActionFilterSchema = z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/);

/** `AuditLog.actorType` values in use (a CHECK follows in the phase 9 migration, D-63 (9)). */
export const AUDIT_ACTOR_TYPES = ['ADMIN', 'CLI', 'SYSTEM'] as const;
export const AuditActorTypeSchema = z.enum(AUDIT_ACTOR_TYPES);
export type AuditActorType = z.infer<typeof AuditActorTypeSchema>;
