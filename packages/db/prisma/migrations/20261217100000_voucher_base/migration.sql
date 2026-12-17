-- Migration voucher_base (2026-12-17): the base of gift cards (Steam CIS, Roblox Global codes).
-- Additive only: four nullable columns, one unique index, one foreign key, three CHECKs and two new
-- triggers on "Voucher". No existing row, function, trigger or other table is changed; nothing sells
-- or reads a card yet. The DELIVERED rule of the orders is the next migration, on its own, so that
-- neither of them ever holds locks on "Order" and "FulfillmentAttempt" together.
--
-- * codeLast4: what support and the customer see without opening the code; NULL for a short code.
-- * keyVersion: which VOUCHER_ENC_KEY sealed codeEnc (it is part of the AAD, with the order id).
-- * attemptId: the purchase that brought the code; UNIQUE, one purchase gives one code.
-- * revealedAt: the first time the customer opened the code, by the clock of the database (UTC).
--
-- ggpin_voucher_guard(), BEFORE INSERT OR UPDATE, ERRCODE GG001 as every guard:
--   1. a row is born for an order and sealed: orderId and keyVersion are required whatever the
--      status, so no path can store a plain code. (A stock row without an order can not exist in this
--      design: the order id is part of what the cipher authenticates.) Then the code never changes: codeEnc, codeHash, codeLast4, keyVersion, skuId and costMicroUsdt are
--      fixed at birth; orderId and attemptId are written once (a code sealed for one order can not be
--      opened for another, so a moved row would be a lost code);
--   2. the links agree: the order bought this very pack, the attempt is that order's;
--   3. SOLD, at birth or later, needs an order, the attempt that bought the code and a sealed code;
--      no row is born revealed;
--   4. SOLD leaves only to INVALID, INVALID is final, a row with an order is never AVAILABLE (a code
--      a customer may have seen is never resold);
--   5. revealedAt is written once, on a SOLD row of a DELIVERED order, and the value is this
--      trigger's clock: whatever the writer sent only means "now".
-- The rules run on writes only: a row that exists today is not looked at until something changes it.
--
-- Locking: no default, so ADD COLUMN does not rewrite the table. "Voucher" is ACCESS EXCLUSIVE for
-- a moment (today the api reads it only for the stock of the catalog: no order, no payment and no
-- delivery touches it); the foreign key also blocks writes to
-- "FulfillmentAttempt" for that moment. lock_timeout makes the deploy fail fast instead of queueing.
-- Grants: the worker's INSERT and the api's column UPDATEs are in deploy/postgres/grants.sql.
SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Voucher" ADD COLUMN     "attemptId" TEXT,
ADD COLUMN     "codeLast4" TEXT,
ADD COLUMN     "keyVersion" INTEGER,
ADD COLUMN     "revealedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "Voucher_attemptId_key" ON "Voucher"("attemptId");

-- AddForeignKey
ALTER TABLE "Voucher" ADD CONSTRAINT "Voucher_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "FulfillmentAttempt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- All three are true for a row whose new columns are NULL, i.e. for every row that exists today.
ALTER TABLE "Voucher" ADD CONSTRAINT "Voucher_code_last4_check" CHECK (
  "codeLast4" IS NULL OR "codeLast4" ~ '^[A-Za-z0-9]{4}$'
);
-- A row with a key version holds a sealed blob (base64 of nonce 12 + tag 16 + at least one byte)
-- and a keyed hash: a plain code can not be stored by mistake.
ALTER TABLE "Voucher" ADD CONSTRAINT "Voucher_sealed_check" CHECK (
  "keyVersion" IS NULL OR (
    "keyVersion" BETWEEN 1 AND 9999
    AND "codeHash" ~ '^[0-9a-f]{64}$'
    AND char_length("codeEnc") BETWEEN 40 AND 4096
    AND "codeEnc" ~ '^[A-Za-z0-9+/]+={0,2}$'
  )
);
ALTER TABLE "Voucher" ADD CONSTRAINT "Voucher_links_check" CHECK (
  ("attemptId" IS NULL AND "revealedAt" IS NULL) OR "orderId" IS NOT NULL
);

CREATE FUNCTION ggpin_voucher_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  born CONSTANT boolean := TG_OP = 'INSERT';
BEGIN
  IF NOT born THEN
    IF (NEW."id", NEW."skuId", NEW."codeEnc", NEW."codeHash", NEW."costMicroUsdt", NEW."createdAt")
         IS DISTINCT FROM
       (OLD."id", OLD."skuId", OLD."codeEnc", OLD."codeHash", OLD."costMicroUsdt", OLD."createdAt")
       OR NEW."codeLast4" IS DISTINCT FROM OLD."codeLast4"
       OR NEW."keyVersion" IS DISTINCT FROM OLD."keyVersion" THEN
      RAISE EXCEPTION '% code, hash, key version, pack and cost never change', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
    IF (OLD."orderId" IS NOT NULL AND NEW."orderId" IS DISTINCT FROM OLD."orderId")
       OR (OLD."attemptId" IS NOT NULL AND NEW."attemptId" IS DISTINCT FROM OLD."attemptId") THEN
      RAISE EXCEPTION '% orderId and attemptId are written once', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status" AND (
         OLD."status" = 'INVALID'
         OR (OLD."status" = 'SOLD' AND NEW."status" <> 'INVALID')) THEN
      RAISE EXCEPTION '% status % -> % is not allowed', TG_TABLE_NAME, OLD."status", NEW."status"
        USING ERRCODE = 'GG001';
    END IF;
    IF NEW."revealedAt" IS DISTINCT FROM OLD."revealedAt" THEN
      IF OLD."revealedAt" IS NOT NULL OR NEW."status" <> 'SOLD' OR NOT EXISTS (
        SELECT 1 FROM public."Order" o WHERE o."id" = NEW."orderId" AND o."status" = 'DELIVERED'
      ) THEN
        RAISE EXCEPTION '% revealedAt is written once, on a SOLD row of a DELIVERED order', TG_TABLE_NAME
          USING ERRCODE = 'GG001';
      END IF;
      -- The columns hold UTC without a zone, as Prisma writes them.
      NEW."revealedAt" := pg_catalog.clock_timestamp() AT TIME ZONE 'UTC';
    END IF;
  ELSE
    IF NEW."orderId" IS NULL OR NEW."keyVersion" IS NULL THEN
      RAISE EXCEPTION '% is created for its order, with a sealed code', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
    IF NEW."revealedAt" IS NOT NULL OR (NEW."status" = 'SOLD' AND NEW."attemptId" IS NULL) THEN
      RAISE EXCEPTION '% is created unrevealed, and SOLD only with its attempt', TG_TABLE_NAME
        USING ERRCODE = 'GG001';
    END IF;
  END IF;

  IF NOT born AND NEW."status" = 'SOLD' AND OLD."status" <> 'SOLD'
     AND (NEW."orderId" IS NULL OR NEW."attemptId" IS NULL OR NEW."keyVersion" IS NULL) THEN
    RAISE EXCEPTION '% is SOLD only with an order, its attempt and a sealed code', TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;

  IF NEW."status" = 'AVAILABLE' AND NEW."orderId" IS NOT NULL
     AND (born OR OLD."status" <> 'AVAILABLE' OR OLD."orderId" IS NULL) THEN
    RAISE EXCEPTION '% with an order is not AVAILABLE', TG_TABLE_NAME USING ERRCODE = 'GG001';
  END IF;

  -- The links, when they are written (they never change afterwards; an order's pack and an
  -- attempt's order are fixed too). Read without a lock: the writer holds the order.
  IF NEW."orderId" IS NOT NULL AND (born OR OLD."orderId" IS NULL) AND NOT EXISTS (
    SELECT 1 FROM public."Order" o WHERE o."id" = NEW."orderId" AND o."skuId" = NEW."skuId"
  ) THEN
    RAISE EXCEPTION '% belongs to an order of its own pack', TG_TABLE_NAME USING ERRCODE = 'GG001';
  END IF;
  IF NEW."attemptId" IS NOT NULL AND (born OR OLD."attemptId" IS NULL) AND NOT EXISTS (
    SELECT 1 FROM public."FulfillmentAttempt" a
    WHERE a."id" = NEW."attemptId" AND a."orderId" = NEW."orderId"
  ) THEN
    RAISE EXCEPTION '% attemptId must be an attempt of its own order', TG_TABLE_NAME
      USING ERRCODE = 'GG001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Voucher_guard" BEFORE INSERT OR UPDATE ON "Voucher"
  FOR EACH ROW EXECUTE FUNCTION ggpin_voucher_guard();
CREATE TRIGGER "Voucher_no_delete" BEFORE DELETE ON "Voucher"
  FOR EACH ROW EXECUTE FUNCTION ggpin_forbid_delete_guard();
