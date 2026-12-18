import {
  ADMIN_CODELESS_BUDGET_FLAG,
  FX_MAX_JUMP_BPS,
  type AdminConfirmationBody,
} from '@repo/shared';
import { adminRoleText } from '../../../common/i18n/admin-role-text';
import { escapeHtml } from '../../../common/i18n/html';
import { bpsPercent } from '../../../common/i18n/bps-percent';
import { translate } from '../../../common/i18n/translate';
import { moneyText } from '../../notifications/owner-alert.renderer';
import { parseFxFlag } from '../settings/admin-fx-flags';

// The admin reads every flag the code is bound to in their own language (owner decision
// 2026-11-18). Only the WORDS change: the binding keeps the raw flags, and a flag this file does
// not know is shown as it is, never hidden, so a new server flag can never slip past unseen.
// Every label is HTML-ready (escaped once, here): admin-otp.message.ts puts them in unescaped.

type Locale = 'uz' | 'ru';

const FLAG = 'alerts.adminConfirm.flag';

/** `override: N recent auto top-up(s), set <hash>` (wallet-admin.input.ts adjustOtpFlags). */
const RECENT_TOPUPS = /^override: (\d+) recent auto top-up\(s\), set ([0-9a-f]{12})$/;
/** `open orders: N open order(s), set <hash>` (wallet-open-orders.ts openOrdersFlag, I-5). */
const OPEN_ORDERS = /^open orders: (\d+) open order\(s\), set ([0-9a-f]{12})$/;
/** `override: blocked, overLimit` (review-credit.checks.ts creditOtpFlags). */
const USER_OVERRIDE = /^override: ((?:blocked|overLimit)(?:, (?:blocked|overLimit))*)$/;

const USER_WARNING: Readonly<Record<string, string>> = {
  blocked: 'userBlocked',
  overLimit: 'userOverLimit',
};

const FX_LABEL = { JUMP: 'fxJump', FIRST: 'fxFirst', FAR: 'fxFar' } as const;

function serverFlagLabel(locale: Locale, flag: string): string {
  if (flag === 'bank-verified') return translate(locale, `${FLAG}.bankVerified`);
  if (flag === ADMIN_CODELESS_BUDGET_FLAG) return translate(locale, `${FLAG}.dailyLimit`);
  if (flag === 'override: none') return translate(locale, `${FLAG}.overrideNone`);
  const recent = RECENT_TOPUPS.exec(flag);
  if (recent !== null) {
    return translate(locale, `${FLAG}.overrideRecentTopups`, {
      count: recent[1] ?? '',
      set: recent[2] ?? '',
    });
  }
  const open = OPEN_ORDERS.exec(flag);
  if (open !== null) {
    return translate(locale, `${FLAG}.openOrders`, { count: open[1] ?? '', set: open[2] ?? '' });
  }
  const user = USER_OVERRIDE.exec(flag);
  if (user !== null) {
    const what = (user[1] ?? '')
      .split(', ')
      .map((w) => translate(locale, `${FLAG}.${USER_WARNING[w] ?? w}`));
    return translate(locale, `${FLAG}.overrideUser`, { what: what.join(', ') });
  }
  const fx = parseFxFlag(flag);
  if (fx !== null && fx.kind === 'LIMIT') {
    return translate(locale, `${FLAG}.fxLimitNow`, { percent: bpsPercent(fx.fromBps) });
  }
  if (fx !== null) {
    return translate(locale, `${FLAG}.${FX_LABEL[fx.kind]}`, {
      pair: fx.pair.replace('_', '/'),
      percent: bpsPercent(FX_MAX_JUMP_BPS),
    });
  }
  return escapeHtml(flag);
}

/** An admin-management body in words (S9a): the role, the name, the activity it sets. */
function adminLabels(locale: Locale, body: AdminConfirmationBody): string[] {
  if (body.action !== 'admins.create' && body.action !== 'admins.update') return [];
  const labels: string[] = [];
  if (body.role !== undefined)
    labels.push(translate(locale, `${FLAG}.adminRole`, { role: adminRoleText(locale, body.role) }));
  if (body.name !== undefined)
    labels.push(translate(locale, `${FLAG}.adminName`, { name: body.name }));
  if (body.action === 'admins.update' && body.isActive !== undefined) {
    labels.push(
      translate(locale, `${FLAG}.${body.isActive ? 'adminReactivate' : 'adminDeactivate'}`),
    );
  }
  return labels;
}

const SKU = `${FLAG}.sku`;
const DASH = '—';

/**
 * A package write (K15 A-3): every price-relevant field the code binds, in the admin's language
 * (the catalog escapes the values); markup as a percent, money in so‘m. A removed fixed price or
 * supplier SKU shows a dash. The product and the package name are the message's object.
 */
function skuPriceLabels(locale: Locale, body: AdminConfirmationBody): string[] {
  if (body.action !== 'catalog.skuUpdate' && body.action !== 'catalog.skuCreate') return [];
  const t = (key: string, value: string | number) => translate(locale, `${SKU}.${key}`, { value });
  const labels: string[] = [];
  if (body.quantity !== undefined) labels.push(t('quantity', body.quantity));
  if (body.supplierSku !== undefined) labels.push(t('supplierSku', body.supplierSku ?? DASH));
  if (body.markupBps !== undefined) labels.push(t('markup', bpsPercent(body.markupBps)));
  if (body.minMarginTiyin !== undefined) {
    labels.push(t('minMargin', moneyText(BigInt(body.minMarginTiyin), locale)));
  }
  if (body.fixedPriceTiyin !== undefined) {
    const fixed = body.fixedPriceTiyin;
    labels.push(t('fixedPrice', fixed === null ? DASH : moneyText(BigInt(fixed), locale)));
  }
  if (body.action === 'catalog.skuCreate') {
    labels.push(translate(locale, `${SKU}.${body.isActive ? 'active' : 'inactive'}`));
  }
  return labels;
}

/** The bulk markup: the new markup, and how many packages it changes (as the code binds them). */
function markupLabels(locale: Locale, body: AdminConfirmationBody): string[] {
  if (body.action !== 'catalog.productMarkup') return [];
  const count = body.packages.filter((sku) => sku.markupBps !== body.markupBps).length;
  return [
    translate(locale, `${SKU}.markup`, { value: bpsPercent(body.markupBps) }),
    translate(locale, `${SKU}.markupPackages`, { count }),
  ];
}

/**
 * The body's own confirmations (the binding holds them) and the server's flags, in words. One
 * server flag may hold several joined by `; ` (`override: blocked; bank-verified`): each is shown.
 */
export function adminConfirmFlagLabels(
  locale: Locale,
  body: AdminConfirmationBody,
  serverFlags: readonly string[],
): string[] {
  const labels: string[] = [
    ...adminLabels(locale, body),
    ...skuPriceLabels(locale, body),
    ...markupLabels(locale, body),
    ...(body.action === 'fx.jumpLimit'
      ? [translate(locale, `${FLAG}.fxLimitNew`, { percent: bpsPercent(body.maxJumpBps) })]
      : []),
  ];
  // A review credit's and an adjustment's override are in the server's flags already.
  if (body.action === 'cards.resume') {
    if (body.confirmOverride) labels.push(translate(locale, `${FLAG}.confirmOverride`));
    if (body.confirmSecurityPause) labels.push(translate(locale, `${FLAG}.confirmSecurityPause`));
  }
  if (body.action === 'cards.retire' && body.emergency) {
    labels.push(translate(locale, `${FLAG}.emergency`));
  }
  if (body.action === 'cards.limit' && body.monthlyLimitTiyin !== undefined) {
    const monthly = body.monthlyLimitTiyin;
    labels.push(
      monthly === null
        ? translate(locale, `${FLAG}.monthlyLimitRemoved`)
        : translate(locale, `${FLAG}.monthlyLimit`, {
            amount: moneyText(BigInt(monthly), locale),
          }),
    );
  }
  for (const joined of serverFlags) {
    for (const flag of joined.split('; ')) {
      if (flag !== '') labels.push(serverFlagLabel(locale, flag));
    }
  }
  return labels;
}
