-- Migration broadcast_photo (D-106, 2026-12-12): the admin broadcast gets an optional picture and
-- the database guards the send state. Additive only: two nullable columns, an index, an FK, CHECKs
-- and a partial unique index. No existing column changes; the table has no rows yet (no writer
-- existed before this migration), so the CHECKs cannot fail on old data.
--
-- * imageSha256: the picture, a MediaAsset by its sha256 (ON DELETE RESTRICT: a picture a
--   broadcast names never goes away; MediaAsset is insert-only anyway).
-- * photoFileId: Telegram's file_id of the picture after its first upload, reused by every later
--   send (no per-user upload); only with a picture, Telegram's own charset.
-- * Broadcast_one_sending: at most ONE broadcast is SENDING (two parallel starts cannot both win).
-- * Broadcast_values_check: texts 1..4096 characters, counters never negative, a started or
--   finished time only after the draft (SENDING/DONE have startedAt; DONE/CANCELLED finishedAt),
--   a button is its two texts and its link together or nothing.
SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Broadcast" ADD COLUMN     "imageSha256" TEXT,
ADD COLUMN     "photoFileId" TEXT;

-- CreateIndex
CREATE INDEX "Broadcast_imageSha256_idx" ON "Broadcast"("imageSha256");

-- AddForeignKey
ALTER TABLE "Broadcast" ADD CONSTRAINT "Broadcast_imageSha256_fkey" FOREIGN KEY ("imageSha256") REFERENCES "MediaAsset"("sha256") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "Broadcast_one_sending" ON "Broadcast" ((true)) WHERE "status" = 'SENDING';

ALTER TABLE "Broadcast" ADD CONSTRAINT "Broadcast_photo_check" CHECK (
  "photoFileId" IS NULL
  OR (
    "imageSha256" IS NOT NULL
    -- Postgres caps a regex repetition count at 255, so the length is its own condition.
    AND char_length("photoFileId") BETWEEN 1 AND 256
    AND "photoFileId" ~ '^[A-Za-z0-9_-]+$'
  )
);

ALTER TABLE "Broadcast" ADD CONSTRAINT "Broadcast_values_check" CHECK (
  char_length("textUz") BETWEEN 1 AND 4096
  AND char_length("textRu") BETWEEN 1 AND 4096
  AND "sentCount" >= 0 AND "failCount" >= 0 AND "blockedCount" >= 0
  AND ("status" = 'DRAFT' OR "status" = 'CANCELLED' OR "startedAt" IS NOT NULL)
  AND ("status" IN ('DRAFT', 'SENDING') OR "finishedAt" IS NOT NULL)
  AND ("buttonUrl" IS NULL) = ("buttonTextUz" IS NULL)
  AND ("buttonUrl" IS NULL) = ("buttonTextRu" IS NULL)
);
