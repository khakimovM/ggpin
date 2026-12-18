// The admin role matrix: the ONE source of who may do what in the admin panel (phase 9 plan 9.2,
// D-63 (3) and (4)). The API guard reads it per route, the money services re-check the role in
// their transaction, the SPA hides buttons with `permissionsFor` (UX only, never a control), and
// the phase 9 role-matrix test compares `routes` below with the Nest router metadata, so a new
// admin route cannot ship without a row here. A role that may not do something gets `404`.
import type { AdminAuditAction } from './admin-audit-actions';
import type { AdminPermission, AdminPermissionRule, AdminRouteRef } from './admin-permission-keys';
import type { AdminRole } from './admin-roles';

const ALL: readonly AdminRole[] = Object.freeze(['OWNER', 'OPERATOR', 'SUPPORT']);
const STAFF: readonly AdminRole[] = Object.freeze(['OWNER', 'OPERATOR']);
const OWNER: readonly AdminRole[] = Object.freeze(['OWNER']);

const get = (path: string): AdminRouteRef => ({ method: 'GET', path: `/admin/${path}` });
const post = (path: string): AdminRouteRef => ({ method: 'POST', path: `/admin/${path}` });
const patch = (path: string): AdminRouteRef => ({ method: 'PATCH', path: `/admin/${path}` });

function read(roles: readonly AdminRole[], ...routes: AdminRouteRef[]): AdminPermissionRule {
  const rule = { roles, write: false, otp: 'NEVER', operatorLimit: false } as const;
  return { ...rule, ownerOnlyHolds: [], auditActions: [], routes };
}

function write(
  roles: readonly AdminRole[],
  route: AdminRouteRef,
  auditActions: readonly AdminAuditAction[],
  extra: Partial<Pick<AdminPermissionRule, 'otp' | 'operatorLimit' | 'ownerOnlyHolds'>> = {},
): AdminPermissionRule {
  return {
    roles,
    write: true,
    otp: extra.otp ?? 'NEVER',
    operatorLimit: extra.operatorLimit ?? false,
    ownerOnlyHolds: extra.ownerOnlyHolds ?? [],
    auditActions,
    routes: [route],
  };
}

// Within OPERATOR's amount limit, and never a NO_PURCHASE hold (D-64 (6)).
const OPERATOR_MONEY = {
  otp: 'ABOVE_THRESHOLD',
  operatorLimit: true,
  ownerOnlyHolds: ['NO_PURCHASE'],
} as const;
const ALWAYS = { otp: 'ALWAYS' } as const;

/** Freezes a plain tree in place: the matrix cannot be changed at run time (review SA-L2). */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

export const ADMIN_PERMISSIONS: Readonly<Record<AdminPermission, AdminPermissionRule>> = deepFreeze(
  {
    // SUPPORT reads orders, users and payments only (D-63 (3) word for word, D-65 D4).
    'dashboard.read': read(STAFF, get('dashboard')),
    'orders.read': read(ALL, get('orders'), get('orders/review-queue'), get('orders/:id')),
    // Field level: an order's cost and profit (the row's `costMinor` / `profitTiyin`, the quote's
    // cost fields); SUPPORT gets `null` in them (D-78 (10)).
    'orders.cost': read(STAFF),
    'users.read': read(
      ALL,
      get('users'),
      get('users/:id'),
      get('users/:id/orders'),
      get('users/:id/ledger'),
      get('users/:id/payments'),
      get('users/:id/referrals'),
      get('users/:id/sessions'),
    ),
    // Field level: SUPPORT sees the phone masked (D-63 (3)). A read that shows a full phone is
    // audited (USER_PHONE_VIEW, one row per admin, user and Tashkent day) and alerts the owners
    // (K15 A-3: a taken-over session that reads phones is seen).
    'users.phoneFull': { ...read(STAFF), auditActions: ['USER_PHONE_VIEW'] },
    // What an adjustment would meet (sets, code, cap), before the OWNER sends it (I-5, S7a).
    'users.adjustPreview': read(OWNER, get('users/:id/adjust-preview')),
    'payments.read': read(
      ALL,
      get('payments/intents'),
      get('payments'),
      get('payments/reviews'),
      get('payments/reviews/:id'),
      get('payments/cards'),
      get('payments/bank-messages/:id'),
      get('payments/reconcile'),
    ),
    'payments.creditPreview': read(OWNER, get('payments/reviews/:id/credit-preview')),
    // Field level: the raw bank text, the balance after it and the channel are OWNER-only (D-63 (3),
    // SA-M5); others get `null` in those three fields.
    // A read that shows the raw text is audited (BANK_MESSAGE_RAW_VIEW, one row per admin, message
    // and Tashkent day) and alerts the owners (K15 A-3).
    'payments.bankMessageRaw': { ...read(OWNER), auditActions: ['BANK_MESSAGE_RAW_VIEW'] },
    'catalog.read': read(
      STAFF,
      get('categories'),
      get('products'),
      get('products/:id'),
      get('products/:id/price-preview'),
    ),
    'settings.read': read(STAFF, get('settings'), get('fx/history'), get('fx/guard')),
    'audit.read': read(STAFF, get('audit-log')),
    // Field level: the audit row's `ip` is shown in full to OWNER only, masked to others (SA-L7).
    'audit.ipFull': read(OWNER),
    'audit.export': { ...read(OWNER, get('audit-log/export.csv')), auditActions: ['AUDIT_EXPORT'] },
    'infra.read': read(
      STAFF,
      get('infra/wallet'),
      get('infra/fragment'),
      get('infra/adapters'),
      get('infra/queues'),
    ),
    'admins.read': read(OWNER, get('admins'), get('admins/:id/sessions')),
    'orders.note': write(ALL, post('orders/:id/notes'), ['ORDER_NOTE']),
    // OPERATOR releases any HELD order except the attempt cap and NO_PURCHASE: those are OWNER's,
    // and only an OWNER release resets the attempt count (p5 S9a).
    'orders.retry': write(STAFF, post('orders/:id/retry'), ['ORDER_RETRY'], {
      ownerOnlyHolds: ['ATTEMPT_CAP', 'NO_PURCHASE'],
    }),
    'orders.cancel': write(STAFF, post('orders/:id/cancel'), ['ORDER_CANCEL'], OPERATOR_MONEY),
    'orders.failAndRefund': write(
      STAFF,
      post('orders/:id/fail-and-refund'),
      ['ORDER_FAIL_REFUND'],
      OPERATOR_MONEY,
    ),
    'orders.resolve': write(OWNER, post('orders/:id/resolve'), ['ORDER_REVIEW_RESOLVE'], {
      otp: 'RULE_OR_ABOVE_THRESHOLD',
    }),
    // A DELIVERED order's refund is money out for goods already given: always the code, and it
    // counts towards the manual-credit daily cap (D-65 D1).
    'orders.refund': write(OWNER, post('orders/:id/refund'), ['ORDER_REFUND'], ALWAYS),
    'users.note': write(ALL, post('users/:id/notes'), ['USER_NOTE']),
    'users.block': write(STAFF, post('users/:id/block'), ['USER_BLOCK']),
    // OPERATOR only blocks; lifting a block is OWNER's, like unfreeze (D-65 D2). Lifting a block or
    // a freeze always needs the code (K15 A-3): a taken-over session cannot reopen an account.
    'users.unblock': write(OWNER, post('users/:id/unblock'), ['USER_UNBLOCK'], ALWAYS),
    'users.freeze': write(STAFF, post('users/:id/freeze'), ['USER_FREEZE']),
    'users.unfreeze': write(OWNER, post('users/:id/unfreeze'), ['USER_UNFREEZE'], ALWAYS),
    'users.sessionsRevoke': write(STAFF, post('users/:id/sessions/revoke'), [
      'USER_SESSIONS_REVOKE',
    ]),
    'users.adjustWallet': write(OWNER, post('users/:id/adjust-wallet'), ['WALLET_ADJUST'], {
      otp: 'CREDIT_ALWAYS_ELSE_ABOVE_THRESHOLD_OR_DAILY',
    }),
    // Crediting a review puts money into a wallet by hand: always the code (D-66).
    'payments.reviewCredit': write(
      OWNER,
      post('payments/reviews/:id/credit'),
      ['REVIEW_CREDIT'],
      ALWAYS,
    ),
    // Codeless reversals count towards the admin's daily budget with codeless debits (owner
    // decision 2026-11-18, SA-S6-3).
    'payments.reverse': write(OWNER, post('payments/:id/reverse'), ['PAYMENT_REVERSE'], {
      otp: 'ABOVE_THRESHOLD_OR_DAILY',
    }),
    'cards.pause': write(OWNER, post('payments/cards/:id/pause'), ['CARD_PAUSE']),
    // Lifting a SECURITY pause (`confirmSecurityPause`) needs the code (D-65 D3).
    'cards.resume': write(OWNER, post('payments/cards/:id/resume'), ['CARD_RESUME'], {
      otp: 'RULE',
    }),
    // Lowering a limit (receive, or the monthly cap) needs the code; raising it does not; any
    // retire always does (owner decision 2026-11-18, SA-S6-3).
    'cards.limit': write(OWNER, post('payments/cards/:id/limit'), ['CARD_LIMIT'], { otp: 'RULE' }),
    'cards.retire': write(
      OWNER,
      post('payments/cards/:id/retire'),
      ['CARD_RETIRE', 'CARD_RETIRE_EMERGENCY'],
      ALWAYS,
    ),
    'catalog.categoryUpdate': write(OWNER, patch('categories/:id'), ['CATEGORY_UPDATE']),
    'catalog.productUpdate': write(OWNER, patch('products/:id'), ['PRODUCT_UPDATE']),
    'catalog.productReorder': write(OWNER, post('products/reorder'), ['PRODUCT_REORDER']),
    // One markup for every formula package of a product: a price change like `skuUpdate`'s, so
    // always the code, bound to the product, the markup and the packages the admin saw.
    'catalog.productMarkup': write(OWNER, post('products/:id/markup'), ['PRODUCT_MARKUP'], ALWAYS),
    // K15 A-3 + delta review SA M-2: every new package needs the code (a formula package at
    // markup 0 / margin 0 is a price change too).
    'catalog.skuCreate': write(OWNER, post('products/:id/skus'), ['SKU_CREATE'], ALWAYS),
    // A change of a price field (markupBps, minMarginTiyin, fixedPriceTiyin), or of the quantity or
    // supplier SKU of a package with a fixed price, needs the code; any other field does not
    // (K15 A-3; the server compares under the product lock).
    'catalog.skuUpdate': write(OWNER, patch('skus/:id'), ['SKU_UPDATE'], { otp: 'RULE' }),
    'catalog.routeUpdate': write(OWNER, patch('routes/:id'), ['ROUTE_UPDATE']),
    // A catalog picture (D-105): OWNER like every catalog write, no code (it prices nothing and
    // shows nowhere until a product update points imageUrl at it).
    'catalog.mediaUpload': write(OWNER, post('media'), ['MEDIA_UPLOAD']),
    // Broadcasts (D-72 (11), (12), D-106): OWNER composes, tests on itself and sends; OPERATOR and
    // SUPPORT only read. The send always asks for the bot code (owner 2026-12-13, D-106) after the
    // mandatory test to the owner's own Telegram; every start raises the owners' adminAction alert.
    'broadcasts.read': read(
      ALL,
      get('broadcasts'),
      get('broadcasts/audience'),
      get('broadcasts/:id'),
    ),
    'broadcasts.create': write(OWNER, post('broadcasts'), ['BROADCAST_CREATE']),
    'broadcasts.update': write(OWNER, patch('broadcasts/:id'), ['BROADCAST_UPDATE']),
    'broadcasts.test': write(OWNER, post('broadcasts/:id/test'), ['BROADCAST_TEST']),
    // Owner decision 2026-12-13 (D-106): every send to all users takes a fresh code.
    'broadcasts.send': write(OWNER, post('broadcasts/:id/send'), ['BROADCAST_SEND'], ALWAYS),
    'broadcasts.cancel': write(OWNER, post('broadcasts/:id/cancel'), ['BROADCAST_CANCEL']),
    // Store banners (docs/04 «Bannerlar»): marketing, so OWNER writes and OPERATOR and SUPPORT
    // read (D-72 (12), docs/09 «Marketing»). No code: a banner moves no money, and every write is
    // audited. The delete is a POST like the other admin actions (the admin router serves no DELETE).
    'banners.read': read(ALL, get('banners'), get('banners/:id')),
    'banners.create': write(OWNER, post('banners'), ['BANNER_CREATE']),
    'banners.update': write(OWNER, patch('banners/:id'), ['BANNER_UPDATE']),
    'banners.delete': write(OWNER, post('banners/:id/delete'), ['BANNER_DELETE']),
    'fx.set': write(OWNER, post('fx'), ['FX_SET'], { otp: 'RULE' }),
    // Raising the live TON jump limit asks for the code, lowering it does not (RULE).
    'fx.jumpLimit': write(OWNER, post('fx/jump-limit'), ['FX_JUMP_LIMIT'], { otp: 'RULE' }),
    'admins.create': write(OWNER, post('admins'), ['ADMIN_CREATE'], ALWAYS),
    'admins.update': write(OWNER, patch('admins/:id'), ['ADMIN_UPDATE'], ALWAYS),
    'admins.sessionsRevoke': write(
      OWNER,
      post('admins/:id/sessions/revoke'),
      ['ADMIN_SESSIONS_REVOKE'],
      ALWAYS,
    ),
    'sessions.revoke': write(OWNER, post('sessions/:id/revoke'), ['ADMIN_SESSION_REVOKE'], ALWAYS),
    'queues.retry': write(OWNER, post('infra/queues/:name/jobs/:id/retry'), ['QUEUE_JOB_RETRY']),
    // Issues a step-up code: open to every role that holds at least one action needing one, and
    // then only for an action this admin may perform now (`adminCodeIssueDecision`, SA-M1).
    // The one write with no AuditLog row of its own: issuing a code changes nothing; the action
    // it confirms records `otpVerified` in its audit row (docs/04 «Confirmations», review N8).
    'confirmations.create': write(STAFF, post('confirmations'), []),
    // Voids one of the admin's OWN Idempotency-Keys (9-B SA-1, owner Q1 2026-11-23): any active
    // admin, no code, no reason. It moves no money; it only stops a late commit of that key.
    'writeKeys.void': write(ALL, post('write-keys/void'), ['IDEMPOTENCY_VOID']),
  },
);
