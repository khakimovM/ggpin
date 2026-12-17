import type { APIRequestContext } from '@playwright/test';

// Reading a response's HTML without a browser, for the protocol-level checks (seo*.http.spec.ts).

export type Attrs = Record<string, string>;

// The attributes (names lower-cased: React writes hrefLang) of every `<tag ...>` in the HTML (double-quoted values, as React writes them).
export function tags(html: string, tag: string): Attrs[] {
  const found: Attrs[] = [];
  for (const match of html.matchAll(new RegExp(`<${tag}\\b([^>]*)>`, 'g'))) {
    const attrs: Attrs = {};
    for (const pair of (match[1] ?? '').matchAll(/([\w:-]+)="([^"]*)"/g)) {
      attrs[(pair[1] ?? '').toLowerCase()] = pair[2] ?? '';
    }
    found.push(attrs);
  }
  return found;
}

// hreflang -> href of the page's <link rel="alternate" hreflang> tags.
export function hreflangs(html: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const link of tags(html, 'link')) {
    const lang = link['hreflang'];
    if (link['rel'] === 'alternate' && lang !== undefined) map[lang] = link['href'] ?? '';
  }
  return map;
}

export const metaContent = (html: string, key: 'name' | 'property', value: string): string[] =>
  tags(html, 'meta')
    .filter((meta) => meta[key] === value)
    .map((meta) => meta['content'] ?? '');

export async function sitemapLocs(request: APIRequestContext): Promise<string[]> {
  const xml = await (await request.get('/sitemap.xml')).text();
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1] ?? '');
}
