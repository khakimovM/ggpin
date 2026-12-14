import {
  AdminBannerBodySchema,
  BANNER_BUTTON_TEXT_MAX_LENGTH,
  BANNER_SORT_MAX,
  BANNER_TEXT_MAX_LENGTH,
  BANNER_TITLE_MAX_LENGTH,
  adminSingleLine,
  isBannerHref,
  type AdminBanner,
  type AdminBannerBody,
  type BannerIcon,
  type BannerTheme,
} from '@repo/shared';
import { adminMediaSrc } from '../catalog/product-image-file';

// The banner editor's model (docs/04 «Bannerlar»): the banner as the fields hold it, its problems
// as the shared schemas see them, and the body it sends. UX only: the API checks everything again.

export interface DraftImage {
  sha256: string;
  /** Where the preview loads it from (the uploaded bytes, or the API's `/media/` route). */
  src: string | null;
}

export interface BannerDraft {
  titleUz: string;
  titleRu: string;
  textUz: string;
  textRu: string;
  buttonTextUz: string;
  buttonTextRu: string;
  buttonHref: string;
  image: DraftImage | null;
  icon: BannerIcon | null;
  theme: BannerTheme;
  /** Typed text of the order field. */
  sortOrder: string;
  isActive: boolean;
}

export type TextIssue = 'required' | 'tooLong' | 'invalid' | 'pair';
export type ButtonIssue = 'incomplete' | 'tooLong' | 'invalid' | 'href';

export interface DraftIssues {
  titleUz: TextIssue | null;
  titleRu: TextIssue | null;
  textUz: TextIssue | null;
  textRu: TextIssue | null;
  buttonTextUz: ButtonIssue | null;
  buttonTextRu: ButtonIssue | null;
  buttonHref: ButtonIssue | null;
  sortOrder: 'invalid' | null;
}

/** Fields whose «required / fill the pair» problem waits until a field was left or a save tried. */
export const WAITING_ISSUES: ReadonlySet<string> = new Set(['required', 'pair', 'incomplete']);

const titleSchema = adminSingleLine(BANNER_TITLE_MAX_LENGTH);
const textSchema = adminSingleLine(BANNER_TEXT_MAX_LENGTH);
const buttonTextSchema = adminSingleLine(BANNER_BUTTON_TEXT_MAX_LENGTH);

const filled = (value: string) => value.trim() !== '';

/** A new banner: active, the design's primary colour with the gift glyph, placed last. */
export function emptyDraft(nextSort: number): BannerDraft {
  return {
    titleUz: '',
    titleRu: '',
    textUz: '',
    textRu: '',
    buttonTextUz: '',
    buttonTextRu: '',
    buttonHref: '',
    image: null,
    icon: 'gift',
    theme: 'primary',
    sortOrder: String(Math.min(nextSort, BANNER_SORT_MAX)),
    isActive: true,
  };
}

export function draftOf(banner: AdminBanner): BannerDraft {
  return {
    titleUz: banner.titleUz,
    titleRu: banner.titleRu,
    textUz: banner.textUz ?? '',
    textRu: banner.textRu ?? '',
    buttonTextUz: banner.button?.textUz ?? '',
    buttonTextRu: banner.button?.textRu ?? '',
    buttonHref: banner.button?.href ?? '',
    image:
      banner.image === null
        ? null
        : { sha256: banner.image.sha256, src: adminMediaSrc(banner.image.url) },
    icon: banner.icon,
    theme: banner.theme,
    sortOrder: String(banner.sortOrder),
    isActive: banner.isActive,
  };
}

/** The order field as a number, or null when it is not a whole number in 0..BANNER_SORT_MAX. */
export function sortOrderOf(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d{1,4}$/.test(value)) return null;
  const number = Number(value);
  return number <= BANNER_SORT_MAX ? number : null;
}

function lineIssue(value: string, schema: typeof titleSchema, max: number): TextIssue | null {
  if (!filled(value)) return 'required';
  if (schema.safeParse(value).success) return null;
  return value.trim().length > max ? 'tooLong' : 'invalid';
}

/** The text under the title: optional, but in both languages or in neither. */
function textIssue(value: string, other: string): TextIssue | null {
  if (!filled(value)) return filled(other) ? 'pair' : null;
  return lineIssue(value, textSchema, BANNER_TEXT_MAX_LENGTH);
}

function buttonTextIssue(value: string): ButtonIssue | null {
  if (!filled(value)) return 'incomplete';
  if (buttonTextSchema.safeParse(value).success) return null;
  return value.trim().length > BANNER_BUTTON_TEXT_MAX_LENGTH ? 'tooLong' : 'invalid';
}

export function draftIssues(draft: BannerDraft): DraftIssues {
  // The button is all or nothing: three empty fields are "no button".
  const anyButton = [draft.buttonTextUz, draft.buttonTextRu, draft.buttonHref].some(filled);
  const href = draft.buttonHref.trim();
  return {
    titleUz: lineIssue(draft.titleUz, titleSchema, BANNER_TITLE_MAX_LENGTH),
    titleRu: lineIssue(draft.titleRu, titleSchema, BANNER_TITLE_MAX_LENGTH),
    textUz: textIssue(draft.textUz, draft.textRu),
    textRu: textIssue(draft.textRu, draft.textUz),
    buttonTextUz: anyButton ? buttonTextIssue(draft.buttonTextUz) : null,
    buttonTextRu: anyButton ? buttonTextIssue(draft.buttonTextRu) : null,
    buttonHref: !anyButton ? null : href === '' ? 'incomplete' : isBannerHref(href) ? null : 'href',
    sortOrder: sortOrderOf(draft.sortOrder) === null ? 'invalid' : null,
  };
}

export const hasIssues = (issues: DraftIssues) => Object.values(issues).some((one) => one !== null);

/** The body of a create or an edit (without the reason), or null while the draft has a problem. */
export function draftBody(draft: BannerDraft): Omit<AdminBannerBody, 'reason'> | null {
  const sortOrder = sortOrderOf(draft.sortOrder);
  if (sortOrder === null || hasIssues(draftIssues(draft))) return null;
  const anyText = filled(draft.textUz);
  const anyButton = [draft.buttonTextUz, draft.buttonTextRu, draft.buttonHref].some(filled);
  const parsed = AdminBannerBodySchema.safeParse({
    titleUz: draft.titleUz,
    titleRu: draft.titleRu,
    textUz: anyText ? draft.textUz : null,
    textRu: anyText ? draft.textRu : null,
    button: anyButton
      ? {
          textUz: draft.buttonTextUz,
          textRu: draft.buttonTextRu,
          href: draft.buttonHref.trim(),
        }
      : null,
    imageSha256: draft.image?.sha256 ?? null,
    icon: draft.icon,
    theme: draft.theme,
    sortOrder,
    isActive: draft.isActive,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * The whole banner as a body with `isActive` set: the list's on/off action (an edit). `banner` must
 * be the banner as the API has it now (`GET /admin/banners/:id` just before the write, audit L-2),
 * never the list's cached row: the PATCH replaces every field and would undo a newer edit. The
 * picture is kept by its sha256 as the API gave it (the API never answers «no picture» for a row
 * that has one).
 */
export function toggledBody(
  banner: AdminBanner,
  isActive: boolean,
): Omit<AdminBannerBody, 'reason'> {
  return {
    titleUz: banner.titleUz,
    titleRu: banner.titleRu,
    textUz: banner.textUz,
    textRu: banner.textRu,
    button: banner.button,
    imageSha256: banner.image?.sha256 ?? null,
    icon: banner.icon,
    theme: banner.theme,
    sortOrder: banner.sortOrder,
    isActive,
  };
}

/**
 * A public https link in its canonical form (`https://ggpin.uz` → `https://ggpin.uz/`), as the API
 * wants it: applied when the field is left, so the admin sees what is sent. A path stays as typed.
 */
export function canonicalHref(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('/')) return raw;
  // Not `URL.canParse` (missing before Safari 17): parse and treat a throw as «not a link».
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return raw;
  }
  return url.protocol === 'https:' ? url.href : raw;
}
