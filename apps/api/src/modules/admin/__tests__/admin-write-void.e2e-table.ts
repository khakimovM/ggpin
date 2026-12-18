import type { AdminKeyedWritePermission } from '@repo/shared';
import { PNG_1X1 } from '../../media/__tests__/media-fixtures';
import { BANNER_BODY } from './admin-write-void.e2e-banners';

// 9-B SA-1: one row per keyed admin write the API serves (a static test, admin-write-void-routes
// .spec.ts, keeps it equal to the served handlers). Each row is a request that passes the body
// schema; after the key is voided it must answer 409 and write nothing, so a code (`otp`) is
// never checked and a fake one is enough.

export interface VoidTargets {
  readonly userId: string;
  readonly paymentId: string;
  readonly reviewId: string;
  readonly cardId: string;
  readonly categoryId: string;
  readonly productId: string;
  readonly skuId: string;
  readonly routeId: string;
  readonly adminId: string;
  readonly sessionId: string;
  readonly broadcastId: string;
  readonly bannerId: string;
}

/** Writes that name no row: their request hash and void use a fixed label. */
const FIXED = ['products', 'media', 'broadcasts', 'banners', 'TON_USDT'] as const;
type FixedTarget = (typeof FIXED)[number];
type Target = keyof VoidTargets | FixedTarget;

export interface VoidCase {
  readonly method: 'POST' | 'PATCH';
  /** The matrix route below `/admin/`, `:id` standing for `target`. */
  readonly route: string;
  readonly target: Target;
  readonly body: (t: VoidTargets) => object;
}

const REASON = 'checked by the void table';
const OTP = { challengeId: 'c'.repeat(32), code: '123456' };
const post = (route: string, target: Target, body: (t: VoidTargets) => object): VoidCase => ({
  method: 'POST',
  route,
  target,
  body,
});
const patch = (route: string, target: Target, body: (t: VoidTargets) => object): VoidCase => ({
  method: 'PATCH',
  route,
  target,
  body,
});
const reason = () => ({ reason: REASON });
export const BROADCAST_DRAFT = {
  textUz: 'Void jadvali',
  textRu: 'Таблица отмены',
  button: null,
  audience: { kind: 'all' },
  imageSha256: null,
} as const;

export const VOID_ROUTE_CASES: Readonly<Partial<Record<AdminKeyedWritePermission, VoidCase>>> = {
  'users.note': post('users/:id/notes', 'userId', () => ({ text: 'void table note' })),
  'users.block': post('users/:id/block', 'userId', reason),
  'users.unblock': post('users/:id/unblock', 'userId', reason),
  'users.freeze': post('users/:id/freeze', 'userId', reason),
  'users.unfreeze': post('users/:id/unfreeze', 'userId', reason),
  'users.sessionsRevoke': post('users/:id/sessions/revoke', 'userId', reason),
  'users.adjustWallet': post('users/:id/adjust-wallet', 'userId', () => ({
    amountTiyin: '-100',
    reason: REASON,
  })),
  'payments.reviewCredit': post('payments/reviews/:id/credit', 'reviewId', (t) => ({
    userId: t.userId,
    reason: REASON,
    otp: OTP,
  })),
  'payments.reverse': post('payments/:id/reverse', 'paymentId', reason),
  'cards.pause': post('payments/cards/:id/pause', 'cardId', reason),
  'cards.resume': post('payments/cards/:id/resume', 'cardId', reason),
  'cards.limit': post('payments/cards/:id/limit', 'cardId', () => ({
    receiveLimitTiyin: '100000',
    reason: REASON,
  })),
  'cards.retire': post('payments/cards/:id/retire', 'cardId', () => ({
    reason: REASON,
    emergency: true,
    otp: OTP,
  })),
  'catalog.categoryUpdate': patch('categories/:id', 'categoryId', () => ({ sort: 7 })),
  'catalog.productUpdate': patch('products/:id', 'productId', () => ({ isActive: true })),
  'catalog.productReorder': post('products/reorder', 'products', (t) => ({
    productIds: [t.productId],
  })),
  'catalog.productMarkup': post('products/:id/markup', 'productId', (t) => ({
    markupBps: 1000,
    packages: [{ id: t.skuId, markupBps: 1500 }],
    reason: REASON,
    otp: OTP,
  })),
  'catalog.skuCreate': post('products/:id/skus', 'productId', () => ({
    labelUz: '75 ta',
    labelRu: '75 шт',
    quantity: 75,
    markupBps: 1200,
    minMarginTiyin: '0',
    isActive: true,
    sort: 3,
  })),
  'catalog.skuUpdate': patch('skus/:id', 'skuId', () => ({ isActive: false })),
  'catalog.routeUpdate': patch('routes/:id', 'routeId', () => ({ isEnabled: false })),
  // D-105: a 1x1 PNG (the upload's runner target is the fixed label `media`).
  'catalog.mediaUpload': post('media', 'media', () => ({ fileBase64: PNG_1X1 })),
  'admins.create': post('admins', 'adminId', () => ({
    telegramId: '700000999',
    name: 'Void table',
    role: 'SUPPORT',
    reason: REASON,
    otp: OTP,
  })),
  'admins.update': patch('admins/:id', 'adminId', () => ({
    isActive: false,
    reason: REASON,
    otp: OTP,
  })),
  'admins.sessionsRevoke': post('admins/:id/sessions/revoke', 'adminId', () => ({
    reason: REASON,
    otp: OTP,
  })),
  'sessions.revoke': post('sessions/:id/revoke', 'sessionId', () => ({ reason: REASON, otp: OTP })),
  // D-106: the broadcasts (a create's runner target is the fixed label `broadcasts`).
  'broadcasts.create': post('broadcasts', 'broadcasts', () => BROADCAST_DRAFT),
  'broadcasts.update': patch('broadcasts/:id', 'broadcastId', () => ({
    ...BROADCAST_DRAFT,
    textUz: 'Void jadvali tahriri',
  })),
  'broadcasts.test': post('broadcasts/:id/test', 'broadcastId', () => ({})),
  'broadcasts.send': post('broadcasts/:id/send', 'broadcastId', () => ({ otp: OTP })),
  'broadcasts.cancel': post('broadcasts/:id/cancel', 'broadcastId', () => ({})),
  // Store banners (docs/04 «Bannerlar»; a create's runner target is the fixed label `banners`).
  'banners.create': post('banners', 'banners', () => BANNER_BODY),
  'banners.update': patch('banners/:id', 'bannerId', () => ({
    ...BANNER_BODY,
    titleUz: `${BANNER_BODY.titleUz} tahriri`,
  })),
  'banners.delete': post('banners/:id/delete', 'bannerId', () => ({})),
  'fx.set': post('fx', 'TON_USDT', () => ({
    pair: 'TON_USDT',
    rate: '3.1',
    confirmRate: '3.1',
    reason: REASON,
    otp: OTP,
  })),
  'fx.jumpLimit': post('fx/jump-limit', 'TON_USDT', () => ({ maxJumpBps: 1500, reason: REASON })),
};

function isFixed(target: Target): target is FixedTarget {
  return FIXED.some((label) => label === target);
}

/**
 * The id a row's request names (the reorder's `products`, the upload's `media`, a new
 * broadcast's `broadcasts`, the FX writes' pair: fixed labels).
 */
export function targetOf(row: VoidCase, t: VoidTargets): string {
  return isFixed(row.target) ? row.target : t[row.target];
}

export function pathOf(row: VoidCase, t: VoidTargets): string {
  return row.route.replace(':id', targetOf(row, t));
}
