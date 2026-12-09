-- Migration k1_live_price_db_clock (K1, D-35 (g)): a LIVE price row is stamped by the database
-- clock, never by the process that writes it. Additive only: one function and two BEFORE INSERT
-- triggers. No column, no existing row and no other table is touched.
--
-- * A row whose "source" starts with 'live:' (packages/shared/src/pricing/live-sources.ts: the
--   live FX pairs and the Fragment cost) gets "createdAt" := clock_timestamp(), whatever the writer
--   sent. A derived TON_UZS row ('derived:<TON_USDT id>*<USDT_UZS id>') whose two parents are both
--   live rows is stamped the same way.
-- * Every other row (simulator, the owner's `fx:set` 'manual' rows, test fixtures) is unchanged:
--   the readers keep ignoring rows stamped more than MAX_CLOCK_SKEW_MS ahead (latestAcceptedAt).
--
-- A live row can therefore never be dated in the future (or the past) by a worker whose clock is
-- wrong; the worker also compares its clock with the database's before each live sync (SKEW).
SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION ggpin_live_price_db_clock() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  parents TEXT;
BEGIN
  IF starts_with(NEW."source", 'live:') THEN
    NEW."createdAt" := clock_timestamp();
    RETURN NEW;
  END IF;
  -- Nested, not AND-ed: CostSnapshot has no "pair" field, and SQL does not promise the order in
  -- which the operands of AND are evaluated.
  IF TG_TABLE_NAME <> 'FxRate' THEN
    RETURN NEW;
  END IF;
  IF NEW."pair" = 'TON_UZS' AND starts_with(NEW."source", 'derived:') THEN
    parents := substr(NEW."source", length('derived:') + 1);
    -- SA I-2: the parents must also be of the right pairs (TON_USDT first, USDT_UZS second).
    IF EXISTS (SELECT 1 FROM "FxRate" a
                WHERE a."id" = split_part(parents, '*', 1) AND a."pair" = 'TON_USDT'
                  AND starts_with(a."source", 'live:'))
       AND EXISTS (SELECT 1 FROM "FxRate" b
                WHERE b."id" = split_part(parents, '*', 2) AND b."pair" = 'USDT_UZS'
                  AND starts_with(b."source", 'live:')) THEN
      NEW."createdAt" := clock_timestamp();
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "FxRate_live_db_clock" BEFORE INSERT ON "FxRate"
  FOR EACH ROW EXECUTE FUNCTION ggpin_live_price_db_clock();
CREATE TRIGGER "CostSnapshot_live_db_clock" BEFORE INSERT ON "CostSnapshot"
  FOR EACH ROW EXECUTE FUNCTION ggpin_live_price_db_clock();
