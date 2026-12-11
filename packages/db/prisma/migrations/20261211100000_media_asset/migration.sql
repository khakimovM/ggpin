-- Migration media_asset (D-105, 2026-12-11): catalog pictures uploaded in the admin panel.
-- Additive only: one new table with its unique key, FK, index and CHECKs. No existing row or table
-- is changed.
--
-- * MediaAsset: the picture's bytes, content-addressed by SHA-256 (unique), so one file is one row
--   however often it is uploaded. Served publicly by the api at /media/<sha256>.<ext>.
-- * MediaAsset_format_check: only PNG, JPEG, WEBP (never SVG: script in an image), a lower-case hex
--   SHA-256, 1 B .. 1 MiB equal to the stored byte length, each side 1..4096 px. The same bounds as
--   the admin upload (apps/api media-sniff.ts); the api recognises the type by magic bytes.
-- * Insert-only by privilege: the api role gets SELECT and INSERT (deploy/postgres/grants.sql).
SET lock_timeout = '5s';

-- CreateTable
CREATE TABLE "MediaAsset" (
    "id" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaAsset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MediaAsset_sha256_key" ON "MediaAsset"("sha256");

-- CreateIndex
CREATE INDEX "MediaAsset_createdById_idx" ON "MediaAsset"("createdById");

-- AddForeignKey
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "AdminUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_format_check" CHECK (
  "mime" IN ('image/png', 'image/jpeg', 'image/webp')
  AND "sha256" ~ '^[0-9a-f]{64}$'
  AND "sizeBytes" BETWEEN 1 AND 1048576
  AND "sizeBytes" = octet_length("bytes")
  AND "width" BETWEEN 1 AND 4096
  AND "height" BETWEEN 1 AND 4096
);
