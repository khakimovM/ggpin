// Store banners (docs/04 «Katalog» — `GET /catalog/banners`, «Bannerlar (admin)»): the announcement
// strip above the web store's catalog. The admin panel writes them (admin-banner-schemas.ts); the
// store reads only the active ones, in the visitor's language. Colours and glyphs are picked from
// fixed lists that map to design tokens on the web (never free CSS), and a link is either an
// internal site path or an https URL on an allowed host (BANNER_EXTERNAL_HOSTS).
import { z } from 'zod';
import { BRAND } from '../brand';
import { ResourceIdSchema } from '../common-schemas';
import { canonicalHttpsUrl } from '../admin/admin-broadcast-schemas';
import { MediaPathSchema } from '../admin/admin-media-schemas';

export const BANNER_TITLE_MAX_LENGTH = 120;
export const BANNER_TEXT_MAX_LENGTH = 300;
export const BANNER_BUTTON_TEXT_MAX_LENGTH = 32;
export const BANNER_HREF_MAX_LENGTH = 512;
export const BANNER_SORT_MAX = 9999;
/** Banners that may exist at once (active or not): a strip, not a feed. */
export const BANNER_MAX_COUNT = 20;

/**
 * The banner's colour: a design-token pair on the web (`bg-primary` + `text-primary-foreground`
 * and so on, each checked for contrast in both themes). Never a free CSS value.
 */
export const BANNER_THEMES = ['primary', 'premium', 'accent', 'soft'] as const;
export const BannerThemeSchema = z.enum(BANNER_THEMES);
export type BannerTheme = z.infer<typeof BannerThemeSchema>;

/**
 * The round glyph at the banner's right edge when it has no picture. `percent` is the referral
 * banner's «1%» of the design (Store.dc.html); the rest are icons of the store's icon set.
 */
export const BANNER_ICONS = ['percent', 'gift', 'star', 'crown', 'gamepad', 'zap'] as const;
export const BannerIconSchema = z.enum(BANNER_ICONS);
export type BannerIcon = z.infer<typeof BannerIconSchema>;

// An internal path: one leading `/`, never `//` or `/\` (a protocol-relative URL to another host),
// no whitespace, backslash, control or format character.
const INTERNAL_PATH = /^\/(?![/\\])[^\s\\\p{Cc}\p{Cf}]*$/u;
// An escaped `/`, `\` or control character (L-1): a server or proxy that decodes it before routing
// would see another path (or another host, `/%2F%2Fevil.test`) than the one checked here.
const ESCAPED_SEPARATOR_OR_CONTROL = /%(?:2f|5c|[01][0-9a-f]|7f)/i;
// The web adds the page-language prefix itself; a stored `/ru/...` would become `/uz/ru/...`.
const LOCALE_SEGMENTS: ReadonlySet<string> = new Set(['uz', 'ru']);
const PROBE_ORIGIN = 'https://internal.invalid';

/**
 * The hosts an external banner link may lead to (M-1): the brand's own domain with its subdomains,
 * and Telegram's `t.me` (that host only). A stolen panel session cannot point every store visitor
 * at a look-alike site: any other host is refused by the API, the panel and the web alike.
 */
export const BANNER_EXTERNAL_HOSTS = Object.freeze([
  { host: BRAND.domain, subdomains: true },
  { host: 't.me', subdomains: false },
] as const);

function decodes(raw: string): boolean {
  try {
    decodeURIComponent(raw);
    return true;
  } catch {
    return false;
  }
}

/**
 * A site path that stays on this site and is written as a browser would write it: no escaped
 * separator or control character, no broken `%` escape, no locale prefix as the first segment.
 */
export function isInternalBannerPath(raw: string): boolean {
  if (!INTERNAL_PATH.test(raw) || ESCAPED_SEPARATOR_OR_CONTROL.test(raw) || !decodes(raw)) {
    return false;
  }
  // Never throws: a path that passed INTERNAL_PATH against a valid base always parses.
  const url = new URL(raw, PROBE_ORIGIN);
  const first = decodeURIComponent(url.pathname.slice(1).split('/', 1).join('')).toLowerCase();
  return (
    url.origin === PROBE_ORIGIN &&
    `${url.pathname}${url.search}${url.hash}` === raw &&
    !LOCALE_SEGMENTS.has(first)
  );
}

/**
 * Whether a host name (as WHATWG writes it: lower case, a trailing dot kept) is on the allowlist:
 * the exact host, or a subdomain of one that allows them (`shop.ggpin.uz`; never
 * `ggpin.uz.evil.com`, `evilggpin.uz` or `ggpin.uz.`). An empty label (`.ggpin.uz`) is refused.
 */
export function isAllowedBannerHost(host: string): boolean {
  if (host.split('.').some((label) => label === '')) return false;
  return BANNER_EXTERNAL_HOSTS.some(
    (allowed) => host === allowed.host || (allowed.subdomains && host.endsWith(`.${allowed.host}`)),
  );
}

/**
 * An https URL to an allowed host (BANNER_EXTERNAL_HOSTS): canonical WHATWG form without user info
 * (as the broadcast button), the default port, a host name that is neither an IP literal (v4 or
 * v6) nor punycode (`xn--`, a look-alike of a known name). A Unicode host is refused too: WHATWG
 * writes it as punycode, so it is not canonical.
 */
export function isPublicHttpsBannerUrl(raw: string): boolean {
  const url = canonicalHttpsUrl(raw);
  if (url === null) return false;
  const host = url.hostname;
  if (url.port !== '' || host.startsWith('[') || /^[\d.]+$/.test(host)) return false;
  if (host.split('.').some((label) => label.startsWith('xn--'))) return false;
  return isAllowedBannerHost(host);
}

/** Where a banner's button leads: an internal path (`/store/profile`) or an allowed https URL. */
export function isBannerHref(raw: string): boolean {
  if (raw.length === 0 || raw.length > BANNER_HREF_MAX_LENGTH) return false;
  return raw.startsWith('/') ? isInternalBannerPath(raw) : isPublicHttpsBannerUrl(raw);
}

export const BannerHrefSchema = z
  .string()
  .max(BANNER_HREF_MAX_LENGTH)
  .refine(isBannerHref, {
    message: `an internal /path or an https URL on ${BRAND.domain} (or a subdomain) or t.me`,
  });

/** `GET /catalog/banners?locale=`: one active banner in the asked language. */
export const CatalogBannerSchema = z.object({
  id: ResourceIdSchema,
  title: z.string().min(1),
  text: z.string().min(1).nullable(),
  /** `/media/<sha256>.<ext>` of an uploaded picture (D-105), or null. */
  imageUrl: MediaPathSchema.nullable(),
  icon: BannerIconSchema.nullable(),
  theme: BannerThemeSchema,
  cta: z.object({ label: z.string().min(1), href: BannerHrefSchema }).nullable(),
});
export type CatalogBanner = z.infer<typeof CatalogBannerSchema>;
