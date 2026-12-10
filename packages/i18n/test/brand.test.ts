import { BRAND } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import admin from '../admin.uz.json';
import ru from '../ru.json';
import uz from '../uz.json';

// D-10: the brand is written in code in one place (packages/shared/src/brand.ts); a text names it
// through `{brand}`, filled by the caller. K9: `bot.beta.closed` and `errors.BETA_CLOSED` had it
// typed in.

function strings(catalog: unknown, prefix = ''): [string, string][] {
  if (typeof catalog === 'string') return [[prefix, catalog]];
  if (typeof catalog !== 'object' || catalog === null) return [];
  return Object.entries(catalog).flatMap(([key, value]) =>
    strings(value, prefix ? `${prefix}.${key}` : key),
  );
}

/**
 * Texts the web app renders without a `brand` value today (apps/web PayOwnerNote, PayFinal,
 * TopupNotes). Each moves to `{brand}` together with its web caller; until then the list may
 * only shrink.
 */
const WEB_PENDING = ['pay.foreign', 'pay.invalid.body', 'tg.topup.notes.own'];

describe('the brand in the catalogs', () => {
  it.each([
    ['uz', uz],
    ['ru', ru],
    ['admin.uz', admin],
  ] as const)('%s never types the brand in (only the listed web texts, for now)', (_n, catalog) => {
    const typed = strings(catalog)
      .filter(([, text]) => text.toLowerCase().includes(BRAND.name))
      .map(([key]) => key);
    expect(typed.filter((key) => !WEB_PENDING.includes(key))).toEqual([]);
  });

  it('the closed beta note names the brand through {brand} in both languages', () => {
    for (const catalog of [uz, ru]) expect(catalog.bot.beta.closed).toContain('{brand}');
  });

  it('an error text has no arguments: every client renders `errors.<CODE>` with none', () => {
    for (const catalog of [uz, ru]) {
      for (const [code, text] of Object.entries(catalog.errors)) {
        expect(text, code).not.toMatch(/\{/);
      }
    }
  });
});
