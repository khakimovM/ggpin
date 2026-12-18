-- Migration supplier_credential (D-120, owner requirement 2026-12-18): the owner adds, replaces and
-- revokes a supplier's API key in the admin panel. Additive only: two new tables, their CHECKs,
-- indexes, foreign keys and triggers. No existing table, column or row is touched; a release that
-- does not know the tables keeps working (the worker then uses BUYPIN_API_KEY_FILE as before).
--
-- * "SupplierCredential" is an append-only chain per supplier. SET carries the key sealed in the
--   browser (envelope v1, packages/shared/src/suppliers/supplier-key-envelope.ts): ECDH P-256 to
--   the worker's pinned public key, so the api that writes the row can never open it. REVOKE takes
--   the key out of force (and the file key stays out: a panel row, once there, rules).
-- * "id" is the AuditLog row of the same transaction (foreign key); the guard trigger holds the
--   row to that audit row (action, supplier, digest / revoked row), to the head of the chain
--   (prevId) and to its own envelope (shape, kid, sealId and sha256 recomputed here).
-- * The chain cannot fork: "prevId" is unique and only one row per supplier starts a chain.
--   Two parallel writers of one head: the second gets a unique violation (409 in the api).
-- * "SupplierCredentialCheck": the worker's verdict on the key it applied, last 4 characters
--   included (the worker computes them after opening; never the browser).
-- * UPDATE and DELETE are refused on both tables for everyone (no runtime role has the grant
--   either, deploy/postgres/grants.sql).
SET lock_timeout = '5s';

-- CreateTable
CREATE TABLE "SupplierCredential" (
    "id" TEXT NOT NULL,
    "supplier" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "prevId" TEXT,
    "kid" TEXT,
    "sealId" TEXT,
    "envelope" TEXT,
    "sealDigest" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupplierCredentialCheck" (
    "id" TEXT NOT NULL,
    "supplier" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "credentialId" TEXT,
    "status" TEXT NOT NULL,
    "last4" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierCredentialCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SupplierCredential_prevId_key" ON "SupplierCredential"("prevId");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierCredential_sealId_key" ON "SupplierCredential"("sealId");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierCredential_sealDigest_key" ON "SupplierCredential"("sealDigest");

-- CreateIndex
CREATE INDEX "SupplierCredential_supplier_createdAt_idx" ON "SupplierCredential"("supplier", "createdAt");

-- CreateIndex
CREATE INDEX "SupplierCredentialCheck_supplier_createdAt_idx" ON "SupplierCredentialCheck"("supplier", "createdAt");

-- CreateIndex
CREATE INDEX "SupplierCredentialCheck_credentialId_idx" ON "SupplierCredentialCheck"("credentialId");

-- One chain per supplier: only one row may start it (raw SQL; Prisma has no partial index).
CREATE UNIQUE INDEX "SupplierCredential_chain_start_key" ON "SupplierCredential"("supplier")
  WHERE "prevId" IS NULL;

-- AddForeignKey
ALTER TABLE "SupplierCredential" ADD CONSTRAINT "SupplierCredential_id_fkey" FOREIGN KEY ("id") REFERENCES "AuditLog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierCredential" ADD CONSTRAINT "SupplierCredential_prevId_fkey" FOREIGN KEY ("prevId") REFERENCES "SupplierCredential"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierCredentialCheck" ADD CONSTRAINT "SupplierCredentialCheck_credentialId_fkey" FOREIGN KEY ("credentialId") REFERENCES "SupplierCredential"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The suppliers the panel manages (SUPPLIER_KEY_SUPPLIERS); a new one is a new migration.
ALTER TABLE "SupplierCredential" ADD CONSTRAINT "SupplierCredential_supplier_check" CHECK (
  "supplier" IN ('BUYPIN')
);

-- SET: every sealed field, each in its one shape; REVOKE: none of them and always a predecessor.
-- The envelope's own content is checked by the guard trigger (a JSON cast is no CHECK material).
-- COALESCE: a NULL column fails the CHECK instead of passing it as unknown.
ALTER TABLE "SupplierCredential" ADD CONSTRAINT "SupplierCredential_kind_check" CHECK (COALESCE(
  CASE "kind"
    WHEN 'SET' THEN
      "kid" ~ '^[0-9a-f]{16}$'
      AND "sealId" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      AND "sealDigest" ~ '^[0-9a-f]{64}$'
      AND char_length("envelope") = 961
    WHEN 'REVOKE' THEN
      "prevId" IS NOT NULL AND "kid" IS NULL AND "sealId" IS NULL AND "envelope" IS NULL
      AND "sealDigest" IS NULL
    ELSE false
  END, false)
);

ALTER TABLE "SupplierCredentialCheck" ADD CONSTRAINT "SupplierCredentialCheck_values_check" CHECK (COALESCE(
  "supplier" IN ('BUYPIN')
  AND "status" IN ('OK', 'REJECTED', 'DECRYPT_FAILED', 'INVALID', 'UNREACHABLE', 'DRY_RUN')
  AND (("source" = 'PANEL' AND "credentialId" IS NOT NULL)
    OR ("source" = 'FILE' AND "credentialId" IS NULL))
  AND CASE
    WHEN "status" IN ('DECRYPT_FAILED', 'INVALID') THEN "last4" IS NULL
    ELSE "last4" IS NOT NULL AND "last4" ~ '^[!-~]{4}$'
  END, false)
);

-- The chain row: its audit row, its place at the head of the chain, its envelope; then the
-- database clock, always after the supplier's newest row. The api writer holds an advisory lock
-- per supplier; the unique indexes above still stop a writer that does not.
CREATE FUNCTION ggpin_supplier_credential_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  prev_row record;
  env jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."AuditLog" a
    WHERE a."id" = NEW."id"
      AND a."action" = CASE NEW."kind" WHEN 'SET' THEN 'SUPPLIER_KEY_SET' ELSE 'SUPPLIER_KEY_REVOKE' END
      AND a."actorType" = 'ADMIN'
      AND a."targetType" = 'SupplierCredential' AND a."targetId" = NEW."id"
      AND a."after" ->> 'supplier' = NEW."supplier"
      AND CASE NEW."kind"
            -- SET: the head the admin saw (replacesId, null for the first row) is the head this
            -- row follows; the key must be present, so a missing one never reads as null.
            WHEN 'SET' THEN a."after" ->> 'sealDigest' = NEW."sealDigest"
              AND a."after" ? 'replacesId'
              AND a."after" ->> 'replacesId' IS NOT DISTINCT FROM NEW."prevId"
            ELSE a."after" ->> 'revokedId' = NEW."prevId"
          END
  ) THEN
    RAISE EXCEPTION 'SupplierCredential % has no audit row of this very change', NEW."id"
      USING ERRCODE = 'GG001';
  END IF;

  IF NEW."prevId" IS NULL THEN
    IF EXISTS (SELECT 1 FROM public."SupplierCredential" s WHERE s."supplier" = NEW."supplier") THEN
      RAISE EXCEPTION 'SupplierCredential %: % has a chain already, name its head', NEW."id",
        NEW."supplier" USING ERRCODE = 'GG001';
    END IF;
  ELSE
    SELECT s."supplier", s."kind" INTO prev_row
    FROM public."SupplierCredential" s WHERE s."id" = NEW."prevId";
    IF NOT FOUND OR prev_row."supplier" <> NEW."supplier"
       OR EXISTS (SELECT 1 FROM public."SupplierCredential" n WHERE n."prevId" = NEW."prevId") THEN
      RAISE EXCEPTION 'SupplierCredential %: % is not the head of the % chain', NEW."id",
        NEW."prevId", NEW."supplier" USING ERRCODE = 'GG001';
    END IF;
    IF NEW."kind" = 'REVOKE' AND prev_row."kind" <> 'SET' THEN
      RAISE EXCEPTION 'SupplierCredential %: only a key in force can be revoked', NEW."id"
        USING ERRCODE = 'GG001';
    END IF;
  END IF;

  IF NEW."kind" = 'SET' THEN
    BEGIN
      env := NEW."envelope"::jsonb;
    EXCEPTION WHEN others THEN
      env := NULL;
    END;
    IF env IS NULL OR jsonb_typeof(env) <> 'object' THEN
      RAISE EXCEPTION 'SupplierCredential % envelope is no JSON object', NEW."id"
        USING ERRCODE = 'GG001';
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(env)) <> 7
       OR env -> 'v' IS DISTINCT FROM '1'::jsonb
       OR env ->> 'alg' IS DISTINCT FROM 'ECDH-P256+HKDF-SHA256+A256GCM'
       OR env ->> 'kid' IS DISTINCT FROM NEW."kid"
       OR env ->> 'sealId' IS DISTINCT FROM NEW."sealId"
       -- Canonical unpadded base64url. 65 and 536 bytes leave 2 bytes in the last group: its
       -- last character carries 4 bits and 2 zero bits (alphabet index a multiple of 4). The
       -- epk starts with byte 0x04 (uncompressed point): 'B', then A..P.
       OR COALESCE(env ->> 'epk', '') !~ '^B[A-P][A-Za-z0-9_-]{84}[AEIMQUYcgkosw048]$'
       OR COALESCE(env ->> 'iv', '') !~ '^[A-Za-z0-9_-]{16}$'
       -- 536 bytes: 715 characters (a regex repeat count stops at 255).
       OR char_length(env ->> 'ct') IS DISTINCT FROM 715
       OR COALESCE(env ->> 'ct', '') !~ '^[A-Za-z0-9_-]+[AEIMQUYcgkosw048]$'
       OR encode(sha256(convert_to(NEW."envelope", 'UTF8')), 'hex')
          IS DISTINCT FROM NEW."sealDigest" THEN
      RAISE EXCEPTION 'SupplierCredential % envelope does not match its columns', NEW."id"
        USING ERRCODE = 'GG001';
    END IF;
  END IF;

  NEW."createdAt" := GREATEST(
    timezone('UTC', clock_timestamp()),
    (SELECT max(s."createdAt") + interval '1 millisecond' FROM public."SupplierCredential" s
     WHERE s."supplier" = NEW."supplier"));
  RETURN NEW;
END;
$$;

-- A check names a SET row of its own supplier; the database stamps its time.
CREATE FUNCTION ggpin_supplier_credential_check_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."credentialId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public."SupplierCredential" s
    WHERE s."id" = NEW."credentialId" AND s."supplier" = NEW."supplier" AND s."kind" = 'SET'
  ) THEN
    RAISE EXCEPTION 'SupplierCredentialCheck: % is no SET row of %', NEW."credentialId",
      NEW."supplier" USING ERRCODE = 'GG001';
  END IF;
  NEW."createdAt" := timezone('UTC', clock_timestamp());
  RETURN NEW;
END;
$$;

CREATE TRIGGER "SupplierCredential_guard" BEFORE INSERT ON "SupplierCredential"
  FOR EACH ROW EXECUTE FUNCTION ggpin_supplier_credential_guard();
CREATE TRIGGER "SupplierCredential_append_only" BEFORE UPDATE OR DELETE ON "SupplierCredential"
  FOR EACH ROW EXECUTE FUNCTION ggpin_forbid_mutation();
CREATE TRIGGER "SupplierCredentialCheck_guard" BEFORE INSERT ON "SupplierCredentialCheck"
  FOR EACH ROW EXECUTE FUNCTION ggpin_supplier_credential_check_guard();
CREATE TRIGGER "SupplierCredentialCheck_append_only" BEFORE UPDATE OR DELETE ON "SupplierCredentialCheck"
  FOR EACH ROW EXECUTE FUNCTION ggpin_forbid_mutation();
