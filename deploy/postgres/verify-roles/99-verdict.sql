-- verify-roles verdict: sums the seven parts of this session (01-07). A part that did not run (or
-- ran twice) is itself a failure, so a partial run can never print OK.
DO $verify$
DECLARE
  fails int := COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_fails', true), ''), '0')::int;
  checks int := COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_checks', true), ''), '0')::int;
  ran text := COALESCE(pg_catalog.current_setting('ggpin.verify_roles_parts', true), '');
BEGIN
  IF ran <> '1234567' THEN
    RAISE EXCEPTION 'verify-roles: incomplete run (parts %, expected 1234567)', ran;
  END IF;
  IF fails > 0 THEN
    RAISE EXCEPTION 'verify-roles: % problem(s) found (% checks)', fails, checks;
  END IF;
  RAISE NOTICE 'verify-roles: OK (% checks)', checks;
END
$verify$;
