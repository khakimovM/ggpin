// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SEO_PRODUCTS } from '../../product/seo-products';
import { OG_CARDS, type OgCardData } from '../og-cards';
import { OG_GLYPHS } from '../og-glyphs';
import { OG_SIZE } from '../og-path';
import { readTokens, tokenReader } from '../og-tokens';
import { renderOg } from '../render-og';

afterEach(() => vi.unstubAllGlobals());

describe('the share pictures', () => {
  it('are one for the site and one per product, in both languages', () => {
    const files = OG_CARDS.map((card) => card.file);
    expect(files).toHaveLength((SEO_PRODUCTS.length + 1) * 2);
    expect(new Set(files).size).toBe(files.length);
    expect(files).toEqual(expect.arrayContaining(['home-uz.png', 'home-ru.png', 'pubg-ru.png']));
  });

  it.each(['uz', 'ru'] as const)(
    'draws a 1200×630 PNG with the bundled fonts only: nothing is fetched (%s)',
    async (locale) => {
      const fetched = vi.fn(() => Promise.reject(new Error('no network')));
      vi.stubGlobal('fetch', fetched);
      // Every letter the pictures of this language use, in both fonts: a missing one would make
      // next/og ask Google Fonts for it.
      const cards = OG_CARDS.filter((card) => card.locale === locale);
      const letters = [...new Set(cards.flatMap((card) => [...card.title, ...card.pay]))].join('');
      const [home] = cards;
      const all: OgCardData[] =
        home === undefined ? [] : [{ ...home, title: letters, pay: letters }];
      expect(all).toHaveLength(1);
      for (const card of all) {
        const png = Buffer.from(await (await renderOg(card)).arrayBuffer());
        expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
        expect(png.readUInt32BE(16)).toBe(OG_SIZE.width);
        expect(png.readUInt32BE(20)).toBe(OG_SIZE.height);
      }
      expect(fetched).not.toHaveBeenCalled();
    },
    30_000,
  );

  it('the glyphs are those of the installed lucide package', () => {
    const FILES: Record<string, string> = { knight: 'chess-knight' };
    const icons = join(__dirname, '../../../../../../../node_modules/lucide-react/dist/esm/icons');
    for (const [name, shapes] of Object.entries(OG_GLYPHS)) {
      const source = readFileSync(join(icons, `${FILES[name] ?? name}.mjs`), 'utf8');
      const paths = [...source.matchAll(/\bd: "([^"]+)"/g)].map((match) => match[1]);
      expect(
        shapes.flatMap((shape) => (shape[0] === 'path' ? [shape[1].d] : [])),
        name,
      ).toEqual(paths);
    }
  });

  it('takes its colours from the design tokens, and stops on a token that does not exist', () => {
    const css = readFileSync(join(process.cwd(), '../../packages/ui/tokens.css'), 'utf8');
    const token = tokenReader(readTokens(css, 'dark'));
    expect(token('star-soft')).toMatch(/^#[0-9A-F]{6}$/i);
    expect(token('background')).not.toBe(tokenReader(readTokens(css, 'light'))('background'));
    expect(() => token('no-such')).toThrow('no design token');
  });
});
