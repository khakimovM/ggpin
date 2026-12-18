-- ggpin role verifier, part 7 (D-120): the supplier API key chain. Same run as 01-06 (one session,
-- catalog only; 99-verdict.sql sums the parts and expects this one too). Part 2 proves the triggers
-- are there and enabled, part 3 the privileges; this part proves what the two guard functions and
-- the CHECKs say, that the chain cannot fork (unique indexes) and that each trigger fires when it
-- must. A later migration that changes one of them updates the value here in the same change.

DO $verify$
DECLARE
  -- name | md5 of the body as migration supplier_credential writes it (carriage returns dropped
  -- first, so a migration applied from a CRLF checkout gives the same value).
  bodies CONSTANT text[] := ARRAY[
    'ggpin_supplier_credential_guard|085e86b5651aa775470f2eeb530bdf70',
    'ggpin_supplier_credential_check_guard|c9a3bc1c7e8fb196f9b5909f2f719ecd'];
  -- table | constraint | md5 of pg_get_constraintdef on PG 16 (the text spans several lines).
  checks_def CONSTANT text[] := ARRAY[
    'SupplierCredential|SupplierCredential_supplier_check|6a788169ea84ee35933b0ed9e9c61eaf',
    'SupplierCredential|SupplierCredential_kind_check|2f557ec11d9cd21233f66cabf48ec427',
    'SupplierCredentialCheck|SupplierCredentialCheck_values_check|bfdfc52ac5bcba2588a0750f81f7ed73'];
  -- table | trigger | tgtype: ROW 1 + BEFORE 2 + INSERT 4 = 7; + DELETE 8 + UPDATE 16 = 27.
  tgtypes CONSTANT text[] := ARRAY[
    'SupplierCredential|SupplierCredential_guard|7',
    'SupplierCredential|SupplierCredential_append_only|27',
    'SupplierCredentialCheck|SupplierCredentialCheck_guard|7',
    'SupplierCredentialCheck|SupplierCredentialCheck_append_only|27'];
  -- The full unique single-column indexes of "SupplierCredential" (replay and fork guards).
  unique_columns CONSTANT text[] := ARRAY['prevId', 'sealId', 'sealDigest'];
  fails int := 0;
  checks int := 0;
  row_text text;
  parts text[];
  got text;
  con_valid boolean;
  col text;
BEGIN
  FOREACH row_text IN ARRAY bodies LOOP
    parts := string_to_array(row_text, '|');
    checks := checks + 1;
    got := NULL;
    SELECT pg_catalog.md5(pg_catalog.replace(p.prosrc, pg_catalog.chr(13), '')) INTO got
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = parts[1];
    IF got IS DISTINCT FROM parts[2] THEN
      RAISE NOTICE 'verify-roles: FAIL function public.% body differs (md5 %)',
        parts[1], coalesce(got, '<missing>');
      fails := fails + 1;
    END IF;
  END LOOP;

  FOREACH row_text IN ARRAY checks_def LOOP
    parts := string_to_array(row_text, '|');
    checks := checks + 1;
    got := NULL;
    con_valid := NULL;
    SELECT pg_catalog.md5(pg_catalog.pg_get_constraintdef(c.oid)), c.convalidated
      INTO got, con_valid
    FROM pg_catalog.pg_constraint c
    WHERE c.conname = parts[2] AND c.conrelid = pg_catalog.format('public.%I', parts[1])::regclass;
    IF got IS DISTINCT FROM parts[3] OR con_valid IS DISTINCT FROM true THEN
      RAISE NOTICE 'verify-roles: FAIL % differs (md5 %, validated %)',
        parts[2], coalesce(got, '<missing>'), coalesce(con_valid::text, '<missing>');
      fails := fails + 1;
    END IF;
  END LOOP;

  FOREACH row_text IN ARRAY tgtypes LOOP
    parts := string_to_array(row_text, '|');
    checks := checks + 1;
    got := NULL;
    SELECT t.tgtype::text INTO got
    FROM pg_catalog.pg_trigger t
    WHERE t.tgname = parts[2] AND t.tgrelid = pg_catalog.format('public.%I', parts[1])::regclass;
    IF got IS DISTINCT FROM parts[3] THEN
      RAISE NOTICE 'verify-roles: FAIL trigger % tgtype is % (want %)',
        parts[2], coalesce(got, '<missing>'), parts[3];
      fails := fails + 1;
    END IF;
  END LOOP;

  FOREACH col IN ARRAY unique_columns LOOP
    checks := checks + 1;
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
      WHERE i.indrelid = 'public."SupplierCredential"'::regclass AND a.attname = col
        AND i.indnkeyatts = 1 AND i.indisunique AND i.indisvalid AND i.indpred IS NULL
    ) THEN
      RAISE NOTICE 'verify-roles: FAIL "SupplierCredential"."%" has no full unique index', col;
      fails := fails + 1;
    END IF;
  END LOOP;

  -- One chain start per supplier: unique on "supplier" alone, only where "prevId" IS NULL.
  checks := checks + 1;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
    WHERE i.indrelid = 'public."SupplierCredential"'::regclass AND a.attname = 'supplier'
      AND i.indnkeyatts = 1 AND i.indisunique AND i.indisvalid
      AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) = '("prevId" IS NULL)'
  ) THEN
    RAISE NOTICE 'verify-roles: FAIL "SupplierCredential" has no unique chain start per supplier';
    fails := fails + 1;
  END IF;

  -- Add this part's counts to the run (session settings; nothing is written).
  PERFORM pg_catalog.set_config('ggpin.verify_roles_fails',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_fails', true), ''), '0')::int + fails)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_checks',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_checks', true), ''), '0')::int + checks)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_parts',
    COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_parts', true), ''), '') || '7', false);
END
$verify$;
