-- Migration fx_jump_limit (owner requirement 2026-12-17, after D-116): the 24 h jump limit of the
-- live TON rate becomes a setting of the admin panel. Additive only: one table, its CHECK, one
-- foreign key and two triggers. No existing table, column or row is touched; a release that does not
-- know the table keeps working (the worker then uses its built-in 2000 bps).
--
-- * Append-only: every change is a new row, the newest one is in force; no row means the default
--   (packages/shared/src/pricing/fx-jump-limit.ts). UPDATE is refused; no runtime role may DELETE.
-- * Its own table, not "Setting": the api may write nothing in "Setting" (the referral and cashback
--   rates live there), and this way it needs no right on it.
-- * "id" is the id of the AuditLog row written in the same transaction (foreign key): a limit
--   without its audit row cannot exist, and one admin action writes at most one limit. The stamp
--   trigger also holds that row to this very change: FX_JUMP_LIMIT with the same new value.
-- * 500..3000 bps: the hard rails of TON_JUMP_LIMIT_MIN_BPS / TON_JUMP_LIMIT_MAX_BPS.
SET lock_timeout = '5s';

-- CreateTable
CREATE TABLE "FxJumpLimit" (
    "id" TEXT NOT NULL,
    "maxJumpBps" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FxJumpLimit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FxJumpLimit_createdAt_idx" ON "FxJumpLimit"("createdAt");

-- AddForeignKey
ALTER TABLE "FxJumpLimit" ADD CONSTRAINT "FxJumpLimit_id_fkey" FOREIGN KEY ("id") REFERENCES "AuditLog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- NOT NULL column, so the CHECK is never NULL.
ALTER TABLE "FxJumpLimit" ADD CONSTRAINT "FxJumpLimit_maxJumpBps_check" CHECK (
  "maxJumpBps" BETWEEN 500 AND 3000
);

-- The row is stamped by the database, whatever the writer sends, and always after the newest one
-- (a clock stepped back must not leave an older limit in force). The writers hold an advisory
-- lock (admin-fx-limit.repository.ts), so "newest" has one order.
CREATE FUNCTION ggpin_fx_jump_limit_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."AuditLog" a
    WHERE a."id" = NEW."id" AND a."action" = 'FX_JUMP_LIMIT'
      AND a."after" ->> 'maxJumpBps' = NEW."maxJumpBps"::text
  ) THEN
    RAISE EXCEPTION 'FxJumpLimit % has no FX_JUMP_LIMIT audit row of the same value', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;
  NEW."createdAt" := GREATEST(
    timezone('UTC', clock_timestamp()),
    (SELECT max("createdAt") + interval '1 millisecond' FROM "FxJumpLimit"));
  RETURN NEW;
END;
$$;

CREATE TRIGGER "FxJumpLimit_stamp" BEFORE INSERT ON "FxJumpLimit"
  FOR EACH ROW EXECUTE FUNCTION ggpin_fx_jump_limit_stamp();
CREATE TRIGGER "FxJumpLimit_no_update" BEFORE UPDATE ON "FxJumpLimit"
  FOR EACH ROW EXECUTE FUNCTION ggpin_forbid_mutation();
