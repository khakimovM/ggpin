import type { AdminBanner } from '@repo/shared';
import { z } from 'zod';
import { AppError } from '../../../common/exceptions/app-error';
import type { AdminAuditRow } from '../write/admin-write.repository';
import { toAdminBanner } from './admin-banner.mapper';

/**
 * The banner columns a BANNER_CREATE / BANNER_UPDATE audit row keeps as `after` (auditBanner in
 * the mapper; the actor fields and a create's `bannerId` sit beside them, so not strict).
 */
const AuditedBannerSchema = z.object({
  titleUz: z.string(),
  titleRu: z.string(),
  textUz: z.string().nullable(),
  textRu: z.string().nullable(),
  buttonTextUz: z.string().nullable(),
  buttonTextRu: z.string().nullable(),
  href: z.string().nullable(),
  imageSha256: z.string().nullable(),
  icon: z.string().nullable(),
  theme: z.string(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
});

/**
 * The banner as a committed create or edit wrote it, rebuilt from its audit row: the answer to a
 * replay whose banner was deleted since (docs/04 «Idempotency-Key»: no 4xx after a commit). Both
 * times are the audit row's. A picture whose upload is gone too is left out (`mime` null): the
 * answer describes a banner that no longer exists, never one to send back.
 */
export function bannerFromAudit(row: AdminAuditRow, mime: string | null): AdminBanner {
  const parsed = AuditedBannerSchema.safeParse(row.after);
  if (!parsed.success) throw new AppError('INTERNAL_ERROR');
  const data = parsed.data;
  const image = data.imageSha256 !== null && mime !== null ? { mime } : null;
  return toAdminBanner({
    id: row.targetId,
    ...data,
    imageSha256: image === null ? null : data.imageSha256,
    image,
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
  });
}
