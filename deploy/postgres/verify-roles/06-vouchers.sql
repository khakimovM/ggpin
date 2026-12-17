-- ggpin role verifier, part 6 (D-115, security review L-2): the gift-card rules themselves. Same run
-- as 01-05 (one session, catalog only; 99-verdict.sql sums the parts and expects this one too).
-- Part 2 proves the triggers are there and enabled, part 3 the privileges; this part proves what the
-- two functions say and that the table still refuses a plain code and a repeated one.
-- A later migration that changes one of them updates the value here in the same change.

DO $verify$
DECLARE
  -- name | md5 of the body as migrations voucher_base and voucher_delivery_guard write it. Carriage
  -- returns are dropped first, so a migration applied from a CRLF checkout gives the same value.
  bodies CONSTANT text[] := ARRAY[
    'ggpin_voucher_guard|db555a8ef3557f3e376702d18574c731',
    'ggpin_order_voucher_delivered_check|b254cc4463ee3af3f4443c8b873e968d'];
  -- As pg_get_constraintdef prints it on PG 16.
  sealed_check_def CONSTANT text := 'CHECK ((("keyVersion" IS NULL) OR ((("keyVersion" >= 1) AND ("keyVersion" <= 9999)) AND ("codeHash" ~ ''^[0-9a-f]{64}$''::text) AND ((char_length("codeEnc") >= 40) AND (char_length("codeEnc") <= 4096)) AND ("codeEnc" ~ ''^[A-Za-z0-9+/]+={0,2}$''::text))))';
  fails int := 0;
  checks int := 0;
  row_text text;
  parts text[];
  fn_md5 text;
  con_def text;
  con_valid boolean;
BEGIN
  FOREACH row_text IN ARRAY bodies LOOP
    parts := string_to_array(row_text, '|');
    checks := checks + 1;
    fn_md5 := NULL;
    SELECT pg_catalog.md5(pg_catalog.replace(p.prosrc, pg_catalog.chr(13), '')) INTO fn_md5
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = parts[1];
    IF fn_md5 IS DISTINCT FROM parts[2] THEN
      RAISE NOTICE 'verify-roles: FAIL function public.% body differs (md5 %)',
        parts[1], coalesce(fn_md5, '<missing>');
      fails := fails + 1;
    END IF;
  END LOOP;

  checks := checks + 1;
  SELECT pg_catalog.pg_get_constraintdef(c.oid), c.convalidated INTO con_def, con_valid
  FROM pg_catalog.pg_constraint c
  WHERE c.conname = 'Voucher_sealed_check' AND c.conrelid = 'public."Voucher"'::regclass;
  IF con_def IS DISTINCT FROM sealed_check_def OR con_valid IS DISTINCT FROM true THEN
    RAISE NOTICE 'verify-roles: FAIL Voucher_sealed_check is % (validated %)',
      coalesce(con_def, '<missing>'), coalesce(con_valid::text, '<missing>');
    fails := fails + 1;
  END IF;

  -- The duplicate check of a code: a plain unique index on "codeHash" alone, whatever its name.
  checks := checks + 1;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
    WHERE i.indrelid = 'public."Voucher"'::regclass AND a.attname = 'codeHash'
      AND i.indnkeyatts = 1 AND i.indisunique AND i.indisvalid AND i.indpred IS NULL
  ) THEN
    RAISE NOTICE 'verify-roles: FAIL "Voucher"."codeHash" has no full unique index';
    fails := fails + 1;
  END IF;

  -- Add this part's counts to the run (session settings; nothing is written).
  PERFORM pg_catalog.set_config('ggpin.verify_roles_fails',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_fails', true), ''), '0')::int + fails)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_checks',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_checks', true), ''), '0')::int + checks)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_parts',
    COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_parts', true), ''), '') || '6', false);
END
$verify$;
