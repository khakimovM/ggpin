// Broadcasts of the admin panel (docs/04 «Rassilka», docs/07 «Rassilka», D-72 (11), D-106):
// OWNER composes, tests on itself and sends one message to the bot's users; OPERATOR and SUPPORT
// read. Text is plain (the bot escapes it), one optional https button, one optional picture
// (a MediaAsset by sha256, sent as a photo with the text as its caption).
import { z } from 'zod';
import { ResourceIdSchema } from '../common-schemas';
import { LOCALES } from '../auth/locale';
import {
  AdminOtpAnswerSchema,
  IsoDateTimeSchema,
  adminPageQueryShape,
  adminQueryInt,
  adminSingleLine,
  adminStateResultShape,
} from './admin-common-schemas';
import { MediaMimeSchema, MediaPathSchema, MediaSha256Schema } from './admin-media-schemas';

/** Telegram's sendMessage text limit (UTF-16 code units, after entity parsing). */
export const BROADCAST_TEXT_MAX_LENGTH = 4096;
/** Telegram's photo caption limit: with a picture the text is the caption (D-106). */
export const BROADCAST_CAPTION_MAX_LENGTH = 1024;
/** Telegram's inline button text is short; the same bound as the outbox keyboard schema. */
export const BROADCAST_BUTTON_TEXT_MAX_LENGTH = 64;
export const BROADCAST_BUTTON_URL_MAX_LENGTH = 512;
/** "Active in the last N days" (User.lastSeenAt): 1..365. */
export const BROADCAST_ACTIVE_DAYS_MAX = 365;

export const BROADCAST_STATUSES = ['DRAFT', 'SENDING', 'DONE', 'CANCELLED'] as const;
export const BroadcastStatusSchema = z.enum(BROADCAST_STATUSES);
export type BroadcastStatus = z.infer<typeof BroadcastStatusSchema>;

/** Field codes a broadcast write may put in `details.fields[].code` (docs/04 «Xatolar (admin)»). */
export const ADMIN_BROADCAST_FIELD_ERROR_CODES = Object.freeze([
  /** path `broadcast`: edit, test or send of a broadcast that is no longer a draft. */
  'BROADCAST_NOT_DRAFT',
  /** path `broadcast`: cancel of a broadcast that already finished (DONE). */
  'BROADCAST_FINISHED',
  /** path `broadcast`: send without a test to the owner after the last edit (D-72 (11)). */
  'BROADCAST_TEST_REQUIRED',
  /** path `broadcast`: the Tashkent day already has BROADCAST_DAILY_MAX started broadcasts. */
  'BROADCAST_DAILY_LIMIT',
  /** path `broadcast`: another broadcast is SENDING right now (one at a time). */
  'BROADCAST_ALREADY_SENDING',
  /** path `broadcast`: the audience has nobody to send to. */
  'BROADCAST_EMPTY_AUDIENCE',
  /** path `textUz` / `textRu`: with a picture the text is a caption, at most 1024 characters. */
  'CAPTION_TOO_LONG',
  /** path `imageSha256`: no uploaded picture has this sha256 (reuses the D-105 code). */
  'MEDIA_NOT_FOUND',
] as const);
export type AdminBroadcastFieldErrorCode = (typeof ADMIN_BROADCAST_FIELD_ERROR_CODES)[number];

// Multi-line plain text: `\n` and the zero-width joiner (emoji sequences such as 👨‍👩‍👧) are the only
// invisible characters allowed; no other control or format character (bidi overrides, NUL, `\r`).
const BROADCAST_TEXT = /^(?:\n|‍|[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}])+$/u;

/** A broadcast text: trimmed, 1..4096 UTF-16 units; the caption bound is checked by the server. */
export const BroadcastTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(BROADCAST_TEXT_MAX_LENGTH)
  .regex(BROADCAST_TEXT);

/**
 * The button link: https only, at most 512 characters, written in its canonical WHATWG form and
 * without user info, so a Telegram client cannot read another host than the one checked
 * (`https://ggpin.uz\@evil.test/`, outbox-button-origins.ts in the api).
 */
export const BroadcastButtonUrlSchema = z
  .string()
  .max(BROADCAST_BUTTON_URL_MAX_LENGTH)
  .refine(isCanonicalHttpsUrl, { message: 'a canonical https URL without user info' });

export function isCanonicalHttpsUrl(raw: string): boolean {
  return canonicalHttpsUrl(raw) !== null;
}

/** The parsed URL when `raw` is a canonical https URL without user info (as above), else null. */
export function canonicalHttpsUrl(raw: string): URL | null {
  // Not `URL.canParse`: the web and the panel run this too, and it is missing before Safari 17
  // (the iOS 16 Telegram web view), where it would throw instead of answering false.
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const canonical =
    url.protocol === 'https:' &&
    url.href === raw &&
    url.username === '' &&
    url.password === '' &&
    url.hostname.includes('.');
  return canonical ? url : null;
}

export const BroadcastButtonSchema = z.strictObject({
  textUz: adminSingleLine(BROADCAST_BUTTON_TEXT_MAX_LENGTH),
  textRu: adminSingleLine(BROADCAST_BUTTON_TEXT_MAX_LENGTH),
  url: BroadcastButtonUrlSchema,
});
export type BroadcastButton = z.infer<typeof BroadcastButtonSchema>;

/**
 * Who receives it (docs/07 «Rassilka»). Every audience excludes users with `isBlocked` or
 * `botBlockedAt`, and `marketingOptOut` (an older column; nothing sets it since D-106). `active`: `User.lastSeenAt` (the last bot update or Mini App
 * login) within the last `days` days. `buyers`: at least one order in status DELIVERED.
 */
export const BroadcastAudienceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('all') }),
  z.strictObject({ kind: z.literal('locale'), locale: z.enum(LOCALES) }),
  z.strictObject({
    kind: z.literal('active'),
    days: z.number().int().min(1).max(BROADCAST_ACTIVE_DAYS_MAX),
  }),
  z.strictObject({ kind: z.literal('buyers') }),
]);
export type BroadcastAudience = z.infer<typeof BroadcastAudienceSchema>;

/** Create and edit send the whole draft (an edit replaces every field and clears `testSentAt`). */
export const AdminBroadcastDraftBodySchema = z.strictObject({
  textUz: BroadcastTextSchema,
  textRu: BroadcastTextSchema,
  button: BroadcastButtonSchema.nullable(),
  audience: BroadcastAudienceSchema,
  /** An uploaded picture (`POST /admin/media`), or null for a text-only message. */
  imageSha256: MediaSha256Schema.nullable(),
});
export type AdminBroadcastDraftBody = z.infer<typeof AdminBroadcastDraftBodySchema>;

/** Test and cancel carry no fields. */
export const AdminBroadcastEmptyBodySchema = z.strictObject({});
export type AdminBroadcastEmptyBody = z.infer<typeof AdminBroadcastEmptyBodySchema>;

/**
 * Send always needs the owner's step-up code (owner decision 2026-12-13, D-106). `otp` is
 * optional in the shape so a request without it gets `400 fields[{ path: "otp", code:
 * "OTP_REQUIRED" }]`, the answer the panel asks for the code on.
 */
export const AdminBroadcastSendBodySchema = z.strictObject({
  otp: AdminOtpAnswerSchema.optional(),
});
export type AdminBroadcastSendBody = z.infer<typeof AdminBroadcastSendBodySchema>;

/** The longest text a draft may have now: the caption bound when it has a picture. */
export function broadcastTextLimit(hasImage: boolean): number {
  return hasImage ? BROADCAST_CAPTION_MAX_LENGTH : BROADCAST_TEXT_MAX_LENGTH;
}

/** The fields whose text is too long for the draft's picture (empty when it fits). */
export function broadcastCaptionProblems(
  draft: Pick<AdminBroadcastDraftBody, 'textUz' | 'textRu' | 'imageSha256'>,
): ('textUz' | 'textRu')[] {
  const limit = broadcastTextLimit(draft.imageSha256 !== null);
  return (['textUz', 'textRu'] as const).filter((field) => draft[field].length > limit);
}

/**
 * `GET /admin/broadcasts/audience`: the audience as query fields, parsed into `{ audience }`
 * (an object, so the API can make a DTO class of it).
 */
export const AdminBroadcastAudienceQuerySchema = z
  .strictObject({
    kind: z.enum(['all', 'locale', 'active', 'buyers']),
    locale: z.enum(LOCALES).optional(),
    days: adminQueryInt(BROADCAST_ACTIVE_DAYS_MAX).optional(),
  })
  .transform((query, ctx): { audience: BroadcastAudience } => {
    const parsed = BroadcastAudienceSchema.safeParse(
      query.kind === 'locale'
        ? { kind: query.kind, locale: query.locale }
        : query.kind === 'active'
          ? { kind: query.kind, days: query.days }
          : { kind: query.kind },
    );
    const extra =
      (query.kind !== 'locale' && query.locale !== undefined) ||
      (query.kind !== 'active' && query.days !== undefined);
    if (parsed.success && !extra) return { audience: parsed.data };
    ctx.addIssue({ code: 'custom', message: 'audience fields do not match kind', path: ['kind'] });
    return z.NEVER;
  });

export const AdminBroadcastAudienceResponseSchema = z.strictObject({
  audience: BroadcastAudienceSchema,
  /** Users who would receive it now (after the opt-out, block and bot-block exclusions). */
  recipientCount: z.number().int().min(0),
});
export type AdminBroadcastAudienceResponse = z.infer<typeof AdminBroadcastAudienceResponseSchema>;

export const AdminBroadcastImageSchema = z.strictObject({
  sha256: MediaSha256Schema,
  mime: MediaMimeSchema,
  /** `/media/<sha256>.<ext>`, for the panel's preview. */
  url: MediaPathSchema,
});

const countersShape = {
  sentCount: z.number().int().min(0),
  failCount: z.number().int().min(0),
  blockedCount: z.number().int().min(0),
} as const;

export const AdminBroadcastSchema = z.strictObject({
  id: ResourceIdSchema,
  status: BroadcastStatusSchema,
  textUz: z.string(),
  textRu: z.string(),
  button: BroadcastButtonSchema.nullable(),
  audience: BroadcastAudienceSchema,
  image: AdminBroadcastImageSchema.nullable(),
  ...countersShape,
  /** DRAFT and SENDING: who matches the audience now; null once DONE or CANCELLED. */
  recipientCount: z.number().int().min(0).nullable(),
  /** The test to the owner after the last edit; null = send is refused. */
  testSentAt: IsoDateTimeSchema.nullable(),
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  createdBy: z.strictObject({ id: ResourceIdSchema, name: z.string() }),
});
export type AdminBroadcast = z.infer<typeof AdminBroadcastSchema>;

/** A list row: the Uzbek text cut to a preview, no button or picture details. */
export const AdminBroadcastRowSchema = z.strictObject({
  id: ResourceIdSchema,
  status: BroadcastStatusSchema,
  preview: z.string(),
  audience: BroadcastAudienceSchema,
  hasImage: z.boolean(),
  ...countersShape,
  testSentAt: IsoDateTimeSchema.nullable(),
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
});
export type AdminBroadcastRow = z.infer<typeof AdminBroadcastRowSchema>;

/** Characters of `textUz` a list row shows. */
export const BROADCAST_PREVIEW_LENGTH = 120;

export const AdminBroadcastListQuerySchema = z.strictObject({
  ...adminPageQueryShape,
  status: BroadcastStatusSchema.optional(),
});
export type AdminBroadcastListQuery = z.infer<typeof AdminBroadcastListQuerySchema>;

/** Every broadcast write answers with the broadcast as it is after the write. */
export const AdminBroadcastResponseSchema = z.strictObject({
  broadcast: AdminBroadcastSchema,
  ...adminStateResultShape,
});
export type AdminBroadcastResponse = z.infer<typeof AdminBroadcastResponseSchema>;
