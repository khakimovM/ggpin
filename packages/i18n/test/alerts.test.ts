import {
  ADMIN_ROLES,
  ALERT_KINDS,
  BANK_FEED_ALERT_PARAMS,
  FULFILLMENT_ALERT_KINDS,
  FULFILLMENT_ALERT_PARAMS,
  PRICE_ALERT_TEXT_CAUSES,
  TOPUP_LIMIT_REASONS,
} from '@repo/shared';
import { describe, expect, it } from 'vitest';
import ru from '../ru.json';
import uz from '../uz.json';

// Same extraction as catalogs.test.ts: `{name}` placeholders only (the bot cannot render ICU).
function placeholders(message: string): string[] {
  return [
    ...new Set([...message.matchAll(/\{(\w+)\}/g)].flatMap((m) => (m[1] ? [m[1]] : []))),
  ].sort();
}

const CATALOGS = [
  ['uz', uz],
  ['ru', ru],
] as const;

describe('owner alert texts (alerts.bankFeed.*)', () => {
  it.each(CATALOGS)('%s has exactly the alert kinds the pipeline can raise', (_locale, catalog) => {
    expect(Object.keys(catalog.alerts.bankFeed).sort()).toEqual([...ALERT_KINDS].sort());
  });

  it.each(CATALOGS)('%s texts take exactly the declared placeholders', (locale, catalog) => {
    const texts: Record<string, string> = catalog.alerts.bankFeed;
    for (const kind of ALERT_KINDS) {
      expect(placeholders(texts[kind] ?? ''), `${locale}:${kind}`).toEqual(
        [...BANK_FEED_ALERT_PARAMS[kind]].sort(),
      );
    }
  });

  it.each(CATALOGS)(
    '%s alerts use no ICU plural/select (the bot renders {name} only)',
    (_l, catalog) => {
      const all = [...Object.values(catalog.alerts.bankFeed), ...Object.values(catalog.alerts.bot)];
      for (const text of all) expect(text).not.toMatch(/\{\s*\w+\s*,/);
      // the two bot-lifecycle alerts take the attempt number and nothing else
      for (const text of Object.values(catalog.alerts.bot)) {
        expect(placeholders(text)).toEqual(['attempt']);
      }
    },
  );

  it.each(CATALOGS)('%s never prints a whole card number or message text', (_l, catalog) => {
    for (const text of Object.values(catalog.alerts.bankFeed)) {
      expect(text).not.toMatch(/\{(pan|number|cardNumber|text|balance|phone)\}/);
    }
  });
});

describe('admin login texts (bot.admin.*, alerts.adminLogin; phase 9 S2)', () => {
  it.each(CATALOGS)(
    '%s takes exactly the values the API passes, never a code in the alert',
    (_l, c) => {
      expect(placeholders(c.bot.admin.code)).toEqual(['brand', 'code', 'device', 'domain', 'ip']);
      expect(c.bot.admin.code).toContain('<code>{code}</code>');
      expect(placeholders(c.bot.admin.newLogin)).toEqual(['brand', 'device', 'ip', 'time']);
      for (const key of ['alreadySent', 'denied', 'sessionEnded', 'linkExpired'] as const) {
        expect(placeholders(c.bot.admin[key]), key).toEqual([]);
      }
      expect(placeholders(c.alerts.adminLogin)).toEqual([
        'device',
        'ip',
        'name',
        'role',
        'telegramId',
        'time',
      ]);
      expect(c.alerts.adminLogin).not.toMatch(/\{\s*\w+\s*,/);
    },
  );

  // K15 (admin on the public internet): security alerts carry only these values — never a code,
  // nonce, token, full IP or raw user agent (the API masks them before rendering).
  it.each(CATALOGS)('%s K15 admin security alerts take exactly the API values', (_l, c) => {
    const who = ['name', 'role', 'telegramId', 'time'];
    const expected: Record<string, string[]> = {
      adminCodeExhausted: [...who, 'attempts', 'device', 'ip'],
      adminLoginLocked: [...who, 'count', 'minutes'],
      adminCodeQuota: who,
      adminLoginFlood: ['count', 'max', 'time'],
      adminSessionNewIp: [...who, 'device', 'ip', 'ipBefore'],
      adminSessionUaChanged: [...who, 'device', 'deviceBefore', 'ip'],
    };
    const alerts = c.alerts as unknown as Record<string, string>;
    for (const [key, names] of Object.entries(expected)) {
      expect(placeholders(alerts[key] ?? ''), key).toEqual([...names].sort());
      expect(alerts[key], key).not.toMatch(/\{\s*\w+\s*,/);
    }
    expect(placeholders(c.bot.admin.sessionNewIp)).toEqual(['brand', 'device', 'ip', 'time']);
  });

  // 9B-M3 (Q8): the bot names a role in words; the panel keeps the enum (design).
  it.each(CATALOGS)('%s names every admin role, with no placeholder', (_l, c) => {
    expect(Object.keys(c.alerts.adminRole).sort()).toEqual([...ADMIN_ROLES].sort());
    for (const text of Object.values(c.alerts.adminRole)) {
      expect(text.trim()).not.toBe('');
      expect(placeholders(text)).toEqual([]);
    }
  });
});

// An ICU argument with a type (`{count, plural, ...}`, `{x, select, ...}`): the bot renders
// {name} only.
const ICU_ARGUMENT = /\{\s*\w+\s*,/;

describe('owner alert texts (alerts.fulfillment.*)', () => {
  it('the ICU check catches an ICU text and lets a plain one through (m1)', () => {
    expect('{count, plural, one {# item} other {# items}}').toMatch(ICU_ARGUMENT);
    expect('{ status , select, a {x} other {y}}').toMatch(ICU_ARGUMENT);
    expect('#{number} buyurtma, {amount}. Buyurtma: {ref}').not.toMatch(ICU_ARGUMENT);
  });

  it.each(CATALOGS)('%s texts take exactly the declared placeholders', (locale, catalog) => {
    const texts: Record<string, unknown> = catalog.alerts.fulfillment;
    for (const kind of FULFILLMENT_ALERT_KINDS) {
      const text = texts[kind];
      expect(typeof text, `${locale}:${kind}`).toBe('string');
      expect(placeholders(String(text)), `${locale}:${kind}`).toEqual(
        [...FULFILLMENT_ALERT_PARAMS[kind]].sort(),
      );
      expect(String(text), `${locale}:${kind}`).not.toMatch(ICU_ARGUMENT);
    }
  });

  // Phase 5 S9 (D-64 (6), (7)): critical texts say so, and name the row the owner looks up.
  it.each(CATALOGS)('%s phase 5 S9 alerts are marked critical', (_l, catalog) => {
    const f = catalog.alerts.fulfillment;
    for (const text of [f.orderNoPurchase, f.reconcileGuardRefused, f.tonLateConfirmed]) {
      expect(text.startsWith('🚨 ')).toBe(true);
      expect(text).toMatch(/\{ref\}$/);
    }
  });
});

describe('wallet notifications (bot.wallet.*)', () => {
  it.each(CATALOGS)('%s credit texts take {amount} and {balance}', (_l, catalog) => {
    for (const key of ['topupCredited', 'topupLateCredited'] as const) {
      expect(placeholders(catalog.bot.wallet[key])).toEqual(['amount', 'balance']);
    }
    expect(placeholders(catalog.bot.wallet.topupButton)).toEqual([]);
    expect(placeholders(catalog.bot.wallet.openTopup)).toEqual([]);
  });

  it.each(CATALOGS)('%s has texts for the new error codes', (_l, catalog) => {
    expect(catalog.errors.TOPUP_ALREADY_PENDING.trim()).not.toBe('');
    expect(catalog.errors.PAYMENT_METHOD_UNAVAILABLE.trim()).not.toBe('');
  });
});

describe('dailyLimit alert: {limit} is a readable label, not a raw code', () => {
  it.each(CATALOGS)('%s has one label per cap, each taking the cap amount', (_l, catalog) => {
    expect(Object.keys(catalog.alerts.limitReason).sort()).toEqual([...TOPUP_LIMIT_REASONS].sort());
    for (const reason of TOPUP_LIMIT_REASONS) {
      const text: string = catalog.alerts.limitReason[reason];
      expect(placeholders(text), reason).toEqual(['cap']);
      expect(text).not.toContain(reason); // the code itself is never what the owner reads
    }
    expect(BANK_FEED_ALERT_PARAMS.dailyLimit).toContain('limit');
  });
});

// The live price sources (docs/06 "Alert"): one text per scope group and cause the worker raises.
describe('price alert texts (alerts.price.*)', () => {
  const ALLOWED = {
    fx: ['affected', 'minutes', 'pair', 'rate'],
    clock: ['minutes'],
    cost: ['minutes'],
    buypin: ['minutes'],
  } as const;

  it.each(CATALOGS)('%s has exactly the declared causes, plain {name} texts only', (_l, c) => {
    for (const group of ['fx', 'clock', 'cost', 'buypin'] as const) {
      const texts: Record<string, string> = c.alerts.price[group];
      expect(Object.keys(texts).sort()).toEqual([...PRICE_ALERT_TEXT_CAUSES[group]].sort());
      for (const [cause, text] of Object.entries(texts)) {
        const allowed: readonly string[] = ALLOWED[group];
        for (const name of placeholders(text)) expect(allowed, cause).toContain(name);
        expect(text, cause).not.toMatch(ICU_ARGUMENT);
      }
    }
  });
});
