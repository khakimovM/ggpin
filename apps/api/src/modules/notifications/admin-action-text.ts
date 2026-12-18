import ru from '@repo/i18n/ru.json';
import uz from '@repo/i18n/uz.json';
import {
  ManualFxPairSchema,
  ManualFxRateSchema,
  fxRateMoveBps,
  isTonJumpLimitBps,
} from '@repo/shared';
import { adminRoleText } from '../../common/i18n/admin-role-text';
import { bpsPercent } from '../../common/i18n/bps-percent';

// The `{action}` of the owner's adminAction alert. Most audited actions are named by their code
// (`WALLET_ADJUST`, `ORDER_RETRY`): the owner opens the audit row by its id. An FX_SET also says what
// changed (audit L-2): the pair, the previous rate, the new one and the move in basis points, read
// from its own AuditLog row (an exchange rate is not a secret); a PRODUCT_MARKUP names the product,
// the new markup and how many packages it changed; an FX_JUMP_LIMIT the old and the new percent. A
// row that does not fit falls back to the bare code: the alert is never lost over its detail.

type Json = { readonly [key: string]: unknown };

function objectOf(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

/** A rate the money module can read: a positive plain decimal (any source wrote it). */
function rateOf(value: unknown): string | null {
  const parsed = ManualFxRateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface AuditForAlert {
  readonly action: string;
  readonly before: unknown;
  readonly after: unknown;
}

/**
 * Owner alerts are in the owner's language (Uzbek, OwnerAlertRenderer) unless told otherwise.
 * NOT HTML-escaped (like adminActorText): the result is the `{action}` parameter, which
 * translate() escapes exactly once.
 */
export function adminActionText(audit: AuditForAlert, locale: 'uz' | 'ru' = 'uz'): string {
  if (audit.action === 'PRODUCT_MARKUP') return markupText(audit, locale);
  if (audit.action === 'FX_JUMP_LIMIT') return jumpLimitText(audit, locale);
  if (audit.action !== 'FX_SET') return audit.action;
  const after = objectOf(audit.after);
  const pair = ManualFxPairSchema.safeParse(after?.['pair']);
  const to = rateOf(after?.['rate']);
  if (!pair.success || to === null) return audit.action;
  const from = rateOf(objectOf(objectOf(audit.before)?.['previous'])?.['rate']);
  return fillPlain(FX_SET_DETAIL[locale], {
    pair: pair.data,
    from: from ?? '-',
    to,
    bps: from === null ? '-' : fxRateMoveBps(pair.data, from, to).toString(),
  });
}

/** «Ustamani hammaga qo‘llash»: the product, the new markup and how many packages changed. */
function markupText(audit: AuditForAlert, locale: 'uz' | 'ru'): string {
  const after = objectOf(audit.after);
  const name = textOf(after?.['nameUz']);
  const bps = after?.['markupBps'];
  const changed = after?.['markups'];
  const validBps = typeof bps === 'number' && Number.isInteger(bps) && bps >= 0 && bps <= 10_000;
  if (name === null || !validBps || !Array.isArray(changed) || changed.length === 0) {
    return audit.action;
  }
  return fillPlain(PRODUCT_MARKUP_DETAIL[locale], {
    name,
    percent: bpsPercent(bps),
    count: String(changed.length),
  });
}

/** The 24 h jump limit of the live TON rate: from which percent to which. */
function jumpLimitText(audit: AuditForAlert, locale: 'uz' | 'ru'): string {
  const to = objectOf(audit.after)?.['maxJumpBps'];
  const from = objectOf(audit.before)?.['maxJumpBps'];
  if (!isTonJumpLimitBps(to) || !isTonJumpLimitBps(from)) return audit.action;
  return fillPlain(FX_JUMP_LIMIT_DETAIL[locale], { from: bpsPercent(from), to: bpsPercent(to) });
}

const FX_JUMP_LIMIT_DETAIL: Readonly<Record<'uz' | 'ru', string>> = {
  uz: uz.alerts.adminActionDetail.FX_JUMP_LIMIT,
  ru: ru.alerts.adminActionDetail.FX_JUMP_LIMIT,
};

const PRODUCT_MARKUP_DETAIL: Readonly<Record<'uz' | 'ru', string>> = {
  uz: uz.alerts.adminActionDetail.PRODUCT_MARKUP,
  ru: ru.alerts.adminActionDetail.PRODUCT_MARKUP,
};

// The FX_SET detail templates, typed from the catalogs (a renamed key fails the build).
const FX_SET_DETAIL: Readonly<Record<'uz' | 'ru', string>> = {
  uz: uz.alerts.adminActionDetail.FX_SET,
  ru: ru.alerts.adminActionDetail.FX_SET,
};

/**
 * `{name}` substitution WITHOUT escaping, private to this file (9B-M round 3 CR #6 / SA I-1): its
 * only result is the alert's `{action}` param, which translate() escapes exactly once; escaping
 * here too would show `&amp;`. A missing param throws, as translate() does.
 */
function fillPlain(template: string, params: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (_whole, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    if (value === undefined) throw new Error(`admin action detail needs param "${name}"`);
    return value;
  });
}

export interface AuditActorForAlert {
  readonly actorType: string;
  readonly actorId: string | null;
  readonly after: unknown;
}

export interface AdminForAlert {
  readonly name: string;
  readonly role: string;
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * The "Kim" line (9B-M3, Q4): an admin is "<name> (<role in words>)", the name and role the row
 * recorded in `after.adminName` / `after.adminRole` (at the time, 9B-M SA F3) or else the current
 * ones; the CLI is "CLI (<operator>)" from `after.operator`; anything else (SYSTEM) is its actor
 * type. Two admin rows record no `adminName` and so show the CURRENT name (accepted, 9B-M round 3
 * CR info): the void tombstone (`after` = voidedAction, adminRole, sessionId) and AUDIT_EXPORT
 * (`after` = the export filters and adminRole).
 *
 * NOT HTML-escaped: it is the `{actor}` parameter, and translate() escapes it exactly once.
 */
export function adminActorText(
  audit: AuditActorForAlert,
  admin: AdminForAlert | null,
  locale: 'uz' | 'ru' = 'uz',
): string {
  const after = objectOf(audit.after);
  if (audit.actorType === 'CLI') {
    const operator = textOf(after?.['operator']);
    return operator === null ? 'CLI' : `CLI (${operator})`;
  }
  if (audit.actorType !== 'ADMIN') return audit.actorType;
  const name = textOf(after?.['adminName']) ?? admin?.name ?? audit.actorId ?? '?';
  const role = textOf(after?.['adminRole']) ?? admin?.role ?? null;
  return role === null ? name : `${name} (${adminRoleText(locale, role)})`;
}

/** The two reads of NotifySourcesRepository the alert needs (a test fakes just these). */
export interface AdminActionSources {
  auditLog(
    id: string,
  ): PromiseLike<(AuditForAlert & AuditActorForAlert & { readonly id: string }) | null>;
  admin(id: string): PromiseLike<AdminForAlert | null>;
}

/**
 * The adminAction alert's parameters, all read from the AuditLog row the job names (the job
 * carries the audit id only, so a job queued before 9B-M3 renders the same way). Null when the
 * row is gone: the job cannot be rendered.
 */
export async function adminActionParams(
  sources: AdminActionSources,
  auditId: string,
  locale: 'uz' | 'ru' = 'uz',
): Promise<Record<string, string> | null> {
  const audit = await sources.auditLog(auditId);
  if (audit === null) return null;
  const admin =
    audit.actorType === 'ADMIN' && audit.actorId !== null
      ? await sources.admin(audit.actorId)
      : null;
  return {
    action: adminActionText(audit, locale),
    actor: adminActorText(audit, admin, locale),
    ref: audit.id,
  };
}
