import {
  AdminBroadcastDraftBodySchema,
  BROADCAST_ACTIVE_DAYS_MAX,
  BROADCAST_BUTTON_TEXT_MAX_LENGTH,
  BroadcastButtonSchema,
  BroadcastTextSchema,
  broadcastCaptionProblems,
  broadcastTextLimit,
  isCanonicalHttpsUrl,
  type AdminBroadcast,
  type AdminBroadcastDraftBody,
  type BroadcastAudience,
  type Locale,
} from '@repo/shared';
import { adminMediaSrc } from '../catalog/product-image-file';

// The compose form's model (docs/07 «Rassilka», D-106): the draft as the fields hold it, its
// problems as the shared schemas see them, and the body it sends. UX only: the API checks again.

export type DraftLang = 'uz' | 'ru';
export type AudienceKind = BroadcastAudience['kind'];

export interface DraftImage {
  sha256: string;
  /** Where the preview loads it from (the uploaded bytes, or the API's `/media/` route). */
  src: string | null;
}

export interface BroadcastDraft {
  textUz: string;
  textRu: string;
  buttonTextUz: string;
  buttonTextRu: string;
  buttonUrl: string;
  audienceKind: AudienceKind;
  locale: Locale;
  /** Typed text of the «active in the last N days» field. */
  days: string;
  image: DraftImage | null;
}

export type TextIssue = 'required' | 'tooLong' | 'captionTooLong' | 'invalid';
export type ButtonIssue = 'incomplete' | 'tooLong' | 'invalid' | 'httpsOnly';

export interface DraftIssues {
  textUz: TextIssue | null;
  textRu: TextIssue | null;
  buttonTextUz: ButtonIssue | null;
  buttonTextRu: ButtonIssue | null;
  buttonUrl: ButtonIssue | null;
  days: 'invalid' | null;
}

const DEFAULT_DAYS = '30';

export function draftOf(broadcast: AdminBroadcast | null): BroadcastDraft {
  const audience: BroadcastAudience = broadcast?.audience ?? { kind: 'all' };
  const image = broadcast?.image ?? null;
  return {
    textUz: broadcast?.textUz ?? '',
    textRu: broadcast?.textRu ?? '',
    buttonTextUz: broadcast?.button?.textUz ?? '',
    buttonTextRu: broadcast?.button?.textRu ?? '',
    buttonUrl: broadcast?.button?.url ?? '',
    audienceKind: audience.kind,
    locale: audience.kind === 'locale' ? audience.locale : 'uz',
    days: audience.kind === 'active' ? String(audience.days) : DEFAULT_DAYS,
    image: image === null ? null : { sha256: image.sha256, src: adminMediaSrc(image.url) },
  };
}

/** The length the counter shows: the text as it is sent (trimmed), in UTF-16 units like Telegram. */
export const textLength = (text: string) => text.trim().length;

export function textIssue(text: string, hasImage: boolean): TextIssue | null {
  const length = textLength(text);
  if (length === 0) return 'required';
  if (!BroadcastTextSchema.safeParse(text).success) {
    return length > broadcastTextLimit(false) ? 'tooLong' : 'invalid';
  }
  return length > broadcastTextLimit(hasImage) ? 'captionTooLong' : null;
}

const filled = (value: string) => value.trim() !== '';

function buttonTextIssue(value: string): ButtonIssue | null {
  if (!filled(value)) return 'incomplete';
  if (BroadcastButtonSchema.shape.textUz.safeParse(value).success) return null;
  return value.trim().length > BROADCAST_BUTTON_TEXT_MAX_LENGTH ? 'tooLong' : 'invalid';
}

/** The days field as a number, or null when it is not a whole number in 1..365. */
export function daysOf(value: string): number | null {
  if (!/^\d{1,3}$/.test(value.trim())) return null;
  const days = Number(value.trim());
  return days >= 1 && days <= BROADCAST_ACTIVE_DAYS_MAX ? days : null;
}

export function draftIssues(draft: BroadcastDraft): DraftIssues {
  const hasImage = draft.image !== null;
  // The button is all or nothing: three empty fields are "no button".
  const anyButton = [draft.buttonTextUz, draft.buttonTextRu, draft.buttonUrl].some(filled);
  const url = draft.buttonUrl.trim();
  return {
    textUz: textIssue(draft.textUz, hasImage),
    textRu: textIssue(draft.textRu, hasImage),
    buttonTextUz: anyButton ? buttonTextIssue(draft.buttonTextUz) : null,
    buttonTextRu: anyButton ? buttonTextIssue(draft.buttonTextRu) : null,
    buttonUrl: !anyButton
      ? null
      : url === ''
        ? 'incomplete'
        : isCanonicalHttpsUrl(url)
          ? null
          : 'httpsOnly',
    days: draft.audienceKind === 'active' && daysOf(draft.days) === null ? 'invalid' : null,
  };
}

export const hasIssues = (issues: DraftIssues) => Object.values(issues).some((one) => one !== null);

/** The audience the draft names, or null while the days field is not valid. */
export function audienceOf(draft: BroadcastDraft): BroadcastAudience | null {
  switch (draft.audienceKind) {
    case 'locale':
      return { kind: 'locale', locale: draft.locale };
    case 'active': {
      const days = daysOf(draft.days);
      return days === null ? null : { kind: 'active', days };
    }
    default:
      return { kind: draft.audienceKind };
  }
}

/** The body of a create or an edit, or null while the draft has a problem. */
export function draftBody(draft: BroadcastDraft): AdminBroadcastDraftBody | null {
  const audience = audienceOf(draft);
  if (audience === null || hasIssues(draftIssues(draft))) return null;
  const anyButton = [draft.buttonTextUz, draft.buttonTextRu, draft.buttonUrl].some(filled);
  const parsed = AdminBroadcastDraftBodySchema.safeParse({
    textUz: draft.textUz,
    textRu: draft.textRu,
    button: anyButton
      ? { textUz: draft.buttonTextUz, textRu: draft.buttonTextRu, url: draft.buttonUrl.trim() }
      : null,
    audience,
    imageSha256: draft.image?.sha256 ?? null,
  });
  if (!parsed.success || broadcastCaptionProblems(parsed.data).length > 0) return null;
  return parsed.data;
}

/**
 * The URL in its canonical form (`https://ggpin.uz` → `https://ggpin.uz/`), as the API wants it
 * (BroadcastButtonUrlSchema): applied when the field is left, so the admin sees what is sent.
 */
export function canonicalUrl(raw: string): string {
  const value = raw.trim();
  if (!URL.canParse(value)) return raw;
  const url = new URL(value);
  return url.protocol === 'https:' ? url.href : raw;
}

/** What the server would store: two drafts that send the same body are the same. */
function comparable(draft: BroadcastDraft) {
  const audience = audienceOf(draft);
  return JSON.stringify([
    draft.textUz,
    draft.textRu,
    draft.buttonTextUz,
    draft.buttonTextRu,
    draft.buttonUrl,
    audience ?? draft.days,
    audience === null ? draft.audienceKind : null,
    draft.image?.sha256 ?? null,
  ]);
}

export const sameDraft = (a: BroadcastDraft, b: BroadcastDraft) => comparable(a) === comparable(b);
