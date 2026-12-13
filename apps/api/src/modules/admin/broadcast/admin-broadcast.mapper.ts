import {
  BROADCAST_PREVIEW_LENGTH,
  BroadcastStatusSchema,
  MediaMimeSchema,
  mediaPathOf,
  type AdminBroadcast,
  type AdminBroadcastDraftBody,
  type AdminBroadcastRow,
  type BroadcastButton,
  type BroadcastStatus,
} from '@repo/shared';
import { AppError } from '../../../common/exceptions/app-error';
import { parseStoredAudience } from '../../notifications/broadcast/broadcast-audience';
import type { AdminBroadcastSource, BroadcastDraftData } from './admin-broadcast.repository';

const iso = (date: Date | null): string | null => (date === null ? null : date.toISOString());

function buttonOf(row: AdminBroadcastSource): BroadcastButton | null {
  if (row.buttonUrl === null || row.buttonTextUz === null || row.buttonTextRu === null) return null;
  return { textUz: row.buttonTextUz, textRu: row.buttonTextRu, url: row.buttonUrl };
}

export function audienceOf(row: Pick<AdminBroadcastSource, 'audience'>) {
  const audience = parseStoredAudience(row.audience);
  // Only the panel writes it, through the shared schema: anything else is a broken row.
  if (audience === null) throw new AppError('INTERNAL_ERROR');
  return audience;
}

export function broadcastStatusOf(row: Pick<AdminBroadcastSource, 'status'>): BroadcastStatus {
  const status = BroadcastStatusSchema.safeParse(row.status); // CHECK Broadcast_status_check
  if (!status.success) throw new AppError('INTERNAL_ERROR');
  return status.data;
}

/** The detail (and every write's answer). `recipientCount` / `pausedUntil` come from the service. */
export function toAdminBroadcast(
  row: AdminBroadcastSource,
  recipientCount: number | null,
  pausedUntil: Date | null,
): AdminBroadcast {
  const mime = MediaMimeSchema.safeParse(row.image?.mime);
  return {
    id: row.id,
    status: broadcastStatusOf(row),
    textUz: row.textUz,
    textRu: row.textRu,
    button: buttonOf(row),
    audience: audienceOf(row),
    image:
      row.imageSha256 !== null && mime.success
        ? { sha256: row.imageSha256, mime: mime.data, url: mediaPathOf(row.imageSha256, mime.data) }
        : null,
    sentCount: row.sentCount,
    failCount: row.failCount,
    blockedCount: row.blockedCount,
    recipientCount,
    testSentAt: iso(row.testSentAt),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    pausedUntil: iso(pausedUntil),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: { id: row.createdBy.id, name: row.createdBy.name },
  };
}

export function toAdminBroadcastRow(row: AdminBroadcastSource): AdminBroadcastRow {
  return {
    id: row.id,
    status: broadcastStatusOf(row),
    preview: Array.from(row.textUz).slice(0, BROADCAST_PREVIEW_LENGTH).join(''),
    audience: audienceOf(row),
    hasImage: row.imageSha256 !== null,
    sentCount: row.sentCount,
    failCount: row.failCount,
    blockedCount: row.blockedCount,
    testSentAt: iso(row.testSentAt),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    createdAt: row.createdAt.toISOString(),
  };
}

/** The draft body as columns (a button is its three fields together or none). */
export function draftData(body: AdminBroadcastDraftBody): BroadcastDraftData {
  return {
    textUz: body.textUz,
    textRu: body.textRu,
    buttonTextUz: body.button?.textUz ?? null,
    buttonTextRu: body.button?.textRu ?? null,
    buttonUrl: body.button?.url ?? null,
    audience: { ...body.audience },
    imageSha256: body.imageSha256,
  };
}

/** The draft columns of a stored row, in the same shape (for the edit's diff). */
export function storedDraft(row: AdminBroadcastSource): BroadcastDraftData {
  return {
    textUz: row.textUz,
    textRu: row.textRu,
    buttonTextUz: row.buttonTextUz,
    buttonTextRu: row.buttonTextRu,
    buttonUrl: row.buttonUrl,
    audience: { ...audienceOf(row) },
    imageSha256: row.imageSha256,
  };
}
