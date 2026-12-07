-- Restore-drill roles (P11-S9). Run by restore-drill.sh as the superuser of the THROW-AWAY drill
-- container before pg_restore, so the dump's owners, grants and RLS policies (TO ggpin_api, ...)
-- restore exactly as in production. Every role is NOLOGIN without a password except ggpin_api,
-- which gets a random one-time password from the drill (environment DRILL_API_PW, read with
-- \getenv: never on a command line, security audit D-L4) so the API can boot
-- against the restored database with the same privileges and RLS it has in production.
-- Never run on a production server. The guard (security audit L-4) accepts only a cluster that is
-- the drill's own: connected as `postgres` (the drill's POSTGRES_USER; production's superuser is
-- ggpin and has no `postgres` role), in the drill database ggpin_restore_drill (never used anywhere
-- else; not *_test, which the production API refuses), with no other user database in the cluster
-- and no superuser named ggpin (both always exist on a production or staging server).
\set ON_ERROR_STOP on
\getenv api_pw DRILL_API_PW

DO $guard$
DECLARE
  other text;
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'drill-roles.sql runs only as the drill superuser postgres, not %', current_user;
  END IF;
  IF current_database() <> 'ggpin_restore_drill' THEN
    RAISE EXCEPTION 'drill-roles.sql runs only in the drill database ggpin_restore_drill, not %', current_database();
  END IF;
  SELECT string_agg(datname, ', ' ORDER BY datname) INTO other FROM pg_catalog.pg_database
  WHERE datname NOT IN ('ggpin_restore_drill', 'postgres', 'template0', 'template1');
  IF other IS NOT NULL THEN
    RAISE EXCEPTION 'drill-roles.sql: this cluster holds other databases (%): not a throw-away drill server', other;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ggpin' AND rolsuper) THEN
    RAISE EXCEPTION 'drill-roles.sql: a superuser ggpin exists: this is not a throw-away drill server';
  END IF;
END
$guard$;

DO $roles$
DECLARE
  r text;
BEGIN
  -- ggpin = the production bootstrap superuser (POSTGRES_USER): it owns what roles.sql and
  -- extensions created, so the dump says OWNER TO ggpin. Here it is a plain NOLOGIN role.
  FOREACH r IN ARRAY ARRAY['ggpin', 'ggpin_owner', 'ggpin_api', 'ggpin_fulfillment', 'ggpin_bankfeed',
                           'ggpin_backup', 'umami'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
END
$roles$;
ALTER ROLE ggpin_backup BYPASSRLS;
GRANT pg_read_all_data TO ggpin_backup;
ALTER ROLE ggpin_api LOGIN PASSWORD :'api_pw';
