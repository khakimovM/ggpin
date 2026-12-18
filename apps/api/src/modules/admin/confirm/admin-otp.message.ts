import type { AdminConfirmationBody } from '@repo/shared';
import { escapeHtml } from '../../../common/i18n/html';
import { TranslationError, translate } from '../../../common/i18n/translate';
import { moneyText } from '../../notifications/owner-alert.renderer';
import { maskTelegramId } from '../admins/admin-allowlist';
import { adminConfirmFlagLabels } from './admin-otp-flags';

// The step-up code message (C-2 / SA-S6-2): the admin sees in Telegram WHAT the code confirms —
// the action's name, the signed amount, the account, card or admin it touches and every flag the
// binding holds, in words (admin-otp-flags.ts) — so a panel session that was taken over cannot
// have a different body confirmed unseen.

type Locale = 'uz' | 'ru';

/** What the server read for the message; never the client's words. */
export interface AdminConfirmSubject {
  /** Signed: + money to the user, − money taken from them; unsigned: a limit. */
  readonly amount?: { readonly tiyin: bigint; readonly signed: boolean };
  readonly user?: { readonly username: string | null; readonly telegramId: bigint };
  readonly card?: { readonly bank: string; readonly last4: string };
  /** The admin a management code acts on (S9a); `name: null` for one not created yet. */
  readonly admin?: { readonly name: string | null; readonly telegramId: bigint };
  /** A package write (K15 A-3): its product and package label in both languages. */
  readonly sku?: {
    readonly productUz: string;
    readonly productRu: string;
    readonly labelUz: string;
    readonly labelRu: string;
  };
  /** A write on a whole product (the bulk markup). */
  readonly product?: { readonly nameUz: string; readonly nameRu: string };
  /** An FX write: its pair and, for a manual rate, the rate itself. */
  readonly fx?: { readonly pair: string; readonly rate: string | null };
}

const NONE = '—';

/**
 * Stands for the flags while the template is rendered: the labels are HTML-ready already (an
 * admin's new name is escaped once inside its label), so they go in after the rendering and are
 * never escaped twice. NUL never occurs in a catalog template nor in an escaped label.
 */
const FLAGS_SLOT = '\u0000flags\u0000';
/** The action's name, HTML-ready already (a catalog text, or the escaped permission key). */
const ACTION_SLOT = '\u0000action\u0000';

function amountText(locale: Locale, amount: AdminConfirmSubject['amount']): string {
  if (amount === undefined) return NONE;
  const text = moneyText(amount.tiyin, locale);
  return amount.signed && amount.tiyin > 0n ? `+${text}` : text;
}

/** Plain text: the catalog template escapes it (`translate` escapes every param). */
function targetText(locale: Locale, subject: AdminConfirmSubject): string {
  if (subject.sku !== undefined) {
    const { sku } = subject;
    return locale === 'ru'
      ? `${sku.productRu} · ${sku.labelRu}`
      : `${sku.productUz} · ${sku.labelUz}`;
  }
  if (subject.product !== undefined) {
    return locale === 'ru' ? subject.product.nameRu : subject.product.nameUz;
  }
  if (subject.fx !== undefined) {
    const pair = subject.fx.pair.replace('_', '/');
    return subject.fx.rate === null ? pair : `${pair} · ${subject.fx.rate}`;
  }
  if (subject.card !== undefined) return `${subject.card.bank} ·${subject.card.last4}`;
  if (subject.admin !== undefined) {
    const masked = maskTelegramId(subject.admin.telegramId);
    return subject.admin.name === null ? masked : `${subject.admin.name} · ${masked}`;
  }
  if (subject.user === undefined) return NONE;
  const masked = maskTelegramId(subject.user.telegramId);
  return subject.user.username === null ? masked : `@${subject.user.username} · ${masked}`;
}

/**
 * The action's name in the admin's language; an action whose words are not in the catalog yet is
 * shown by its permission key (`users.unblock`), never hidden and never a failed code issue.
 */
function actionText(locale: Locale, action: AdminConfirmationBody['action']): string {
  try {
    return translate(locale, `alerts.adminConfirm.action.${action}`);
  } catch (error) {
    if (!(error instanceof TranslationError)) throw error;
    return escapeHtml(action);
  }
}

/** The whole message; `code` stays right after the first colon (the panel's tests read it). */
export function adminConfirmText(
  locale: Locale,
  input: {
    readonly code: string;
    readonly body: AdminConfirmationBody;
    readonly serverFlags: readonly string[];
    readonly subject: AdminConfirmSubject;
  },
): string {
  const flags = adminConfirmFlagLabels(locale, input.body, input.serverFlags);
  // A card limit change shows its new limit, not a sum of money (owner decision 2026-11-18).
  const amountLabel = input.body.action === 'cards.limit' ? 'newLimit' : 'amount';
  const text = translate(locale, 'alerts.adminConfirm.code', {
    code: input.code,
    action: ACTION_SLOT,
    amountLabel: translate(locale, `alerts.adminConfirm.label.${amountLabel}`),
    amount: amountText(locale, input.subject.amount),
    target: targetText(locale, input.subject),
    flags: FLAGS_SLOT,
  });
  const shown = flags.length === 0 ? NONE : flags.join('; ');
  const action = actionText(locale, input.body.action);
  return text.replace(ACTION_SLOT, () => action).replace(FLAGS_SLOT, () => shown);
}
