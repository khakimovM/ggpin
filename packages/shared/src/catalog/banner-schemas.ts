// Store banners (docs/04 «Katalog» — `GET /catalog/banners`, «Bannerlar (admin)»): the announcement
// strip above the web store's catalog. The admin panel writes them (admin-banner-schemas.ts); the
// store reads only the active ones, in the visitor's language. Colours and glyphs are picked from
// fixed lists that map to design tokens on the web (never free CSS), and a link is either an
// internal site path or a public https URL.
import { z } from 'zod';
import { ResourceIdSchema } from '../common-schemas';
import { isCanonicalHttpsUrl } from '../admin/admin-broadcast-schemas';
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
const PROBE_ORIGIN = 'https://internal.invalid';

/** A site path that stays on this site and is written as a browser would write it. */
export function isInternalBannerPath(raw: string): boolean {
  if (!INTERNAL_PATH.test(raw)) return false;
  const url = new URL(raw, PROBE_ORIGIN);
  return url.origin === PROBE_ORIGIN && `${url.pathname}${url.search}${url.hash}` === raw;
}

/**
 * A public https URL: canonical WHATWG form without user info (as the broadcast button), the
 * default port, a host name that is neither an IP literal (v4 or v6) nor punycode (`xn--`, a
 * look-alike of a known name). A Unicode host is refused too: WHATWG writes it as punycode, so it
 * is not canonical.
 */
export function isPublicHttpsBannerUrl(raw: string): boolean {
  if (!isCanonicalHttpsUrl(raw)) return false;
  const url = new URL(raw);
  const host = url.hostname;
  if (url.port !== '' || host.startsWith('[') || /^[\d.]+$/.test(host)) return false;
  return !host.split('.').some((label) => label.startsWith('xn--'));
}

/** Where a banner's button leads: an internal path (`/store/profile`) or a public https URL. */
export function isBannerHref(raw: string): boolean {
  if (raw.length === 0 || raw.length > BANNER_HREF_MAX_LENGTH) return false;
  return raw.startsWith('/') ? isInternalBannerPath(raw) : isPublicHttpsBannerUrl(raw);
}

export const BannerHrefSchema = z
  .string()
  .max(BANNER_HREF_MAX_LENGTH)
  .refine(isBannerHref, { message: 'an internal /path or a public https URL' });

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
