import { BannerIconSchema, BannerThemeSchema, MediaSha256Schema } from '@repo/shared';
import type { ActionFields } from '../../lib/idempotency';
import type { BannerDraft } from './banner-draft';

// After an unknown outcome the editor is refilled with what was sent (memory only, the registry's
// `fields`), so the same body can be resent under the same key. The picture keeps its sha256; its
// preview source is not kept (it may be a large data URL), so the preview shows a note instead.

const TEXT_KEYS = [
  'titleUz',
  'titleRu',
  'textUz',
  'textRu',
  'buttonTextUz',
  'buttonTextRu',
  'buttonHref',
  'sortOrder',
] as const;

export function fieldsOf(draft: BannerDraft): ActionFields {
  return {
    ...Object.fromEntries(TEXT_KEYS.map((key) => [key, draft[key]])),
    imageSha256: draft.image?.sha256 ?? '',
    icon: draft.icon ?? '',
    theme: draft.theme,
    isActive: draft.isActive,
  };
}

/** The draft as it was sent, or `fallback` where a stored field is missing or not valid. */
export function draftFromFields(fields: ActionFields | null, fallback: BannerDraft): BannerDraft {
  if (fields === null) return fallback;
  const text = (key: string, value: string) => {
    const stored = fields[key];
    return typeof stored === 'string' ? stored : value;
  };
  const texts = Object.fromEntries(TEXT_KEYS.map((key) => [key, text(key, fallback[key])]));
  const sha = MediaSha256Schema.safeParse(fields.imageSha256);
  const icon = fields.icon === '' ? null : BannerIconSchema.safeParse(fields.icon).data;
  const theme = BannerThemeSchema.safeParse(fields.theme).data;
  return {
    ...fallback,
    ...texts,
    image: sha.success
      ? { sha256: sha.data, src: fallback.image?.sha256 === sha.data ? fallback.image.src : null }
      : fields.imageSha256 === ''
        ? null
        : fallback.image,
    icon: icon === undefined ? fallback.icon : icon,
    theme: theme ?? fallback.theme,
    isActive: typeof fields.isActive === 'boolean' ? fields.isActive : fallback.isActive,
  };
}
