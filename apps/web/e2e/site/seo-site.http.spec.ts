import { expect, test } from '@playwright/test';
import { SEO_PRODUCTS } from '../../src/features/site/product/seo-products';
import { metaContent, sitemapLocs, tags } from './html-support';

// Checks over the whole site at once, run in the `http` project: the share pictures, that every page
// speaks for itself, and that no page links to one that does not answer.

test.describe('every sitemap URL together', () => {
  test('every share picture is a 1200×630 PNG; a name that is not one is a 404', async ({
    request,
  }) => {
    const pictures = new Set<string>();
    for (const loc of await sitemapLocs(request)) {
      const html = await (await request.get(loc)).text();
      for (const image of metaContent(html, 'property', 'og:image')) pictures.add(image);
    }
    // The site's own and one per product, in two languages.
    expect(pictures.size).toBe((SEO_PRODUCTS.length + 1) * 2);
    for (const url of pictures) {
      const response = await request.get(url);
      expect(response.status(), url).toBe(200);
      expect(response.headers()['content-type'], url).toBe('image/png');
      // The address stays when the drawing changes, so it must not be kept for ever.
      expect(response.headers()['cache-control'], url).toBe(
        'public, max-age=86400, stale-while-revalidate=604800',
      );
      const png = await response.body();
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], url).toEqual([1200, 630]);
      // Messengers give up on a heavy preview (WhatsApp: 600 KB).
      expect(png.byteLength, url).toBeLessThan(300_000);
    }
    expect((await request.get('/og/nope-uz.png')).status()).toBe(404);
  });

  test('no two pages share a title or a description', async ({ request }) => {
    const seen = new Map<string, string>();
    for (const loc of await sitemapLocs(request)) {
      const html = await (await request.get(loc)).text();
      const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '';
      const [description = ''] = metaContent(html, 'name', 'description');
      for (const text of [title, description]) {
        expect(text, loc).not.toBe('');
        expect(text, loc).not.toContain('\u2060');
        expect(seen.get(text), `${loc}: ${text}`).toBeUndefined();
        seen.set(text, loc);
      }
    }
  });

  test('every link inside the site from a page of the sitemap answers (no dead link)', async ({
    request,
  }) => {
    const targets = new Set<string>();
    for (const loc of await sitemapLocs(request)) {
      const html = await (await request.get(loc)).text();
      for (const { href = '' } of tags(html, 'a')) {
        if (href.startsWith('/')) targets.add(href.replace(/[?#].*$/, '') || '/');
      }
    }
    for (const { path } of SEO_PRODUCTS) {
      expect(targets).toContain(path);
      expect(targets).toContain(`/ru${path}`);
    }
    for (const path of targets) expect((await request.get(path)).status(), path).toBe(200);
  });
});
