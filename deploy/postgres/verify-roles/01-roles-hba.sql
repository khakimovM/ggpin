-- ggpin role verifier (P11-S6, F-6): compares the LIVE catalog of the production database with the
-- expected privilege matrix below and fails on any difference. Catalog queries only: no table row is
-- read, nothing is written. This matrix is the second, independent copy of grants.sql: a grant added
-- to one file and not the other, a new table nobody decided about, a drifted role attribute or a
-- missing RLS SELECT policy (which would hide rows WITHOUT an error) all fail here. It also checks
-- the role attributes and connection limits, the pg_hba.conf FILE (pg_hba_file_rules reads the file
-- on disk, not the rules the server loaded: after an edit, pg_reload_conf() makes them the same),
-- that no other role is a superuser or bypasses RLS, no SECURITY DEFINER function, every function
-- with a pinned search_path, no role-level setting, no GRANT on a server parameter, no default
-- privileges for a ggpin role, and exactly the expected triggers, all enabled.
--
-- Who runs it: the bootstrap superuser over the local socket (preflight --expect-running, S6-F),
-- every file of deploy/postgres/verify-roles/ in name order in ONE session:
--   cat deploy/postgres/verify-roles/*.sql | docker compose -f deploy/compose.prod.yml exec -T \
--     postgres psql -X -v ON_ERROR_STOP=1 -U ggpin -d ggpin
-- Each problem is printed as a NOTICE line `verify-roles: FAIL ...`; 99-verdict.sql then raises an
-- error (psql exit status 3). A clean run prints `verify-roles: OK (N checks)`.
-- Four DO blocks (P11-S6 round 6, CR #3: one file of 600+ lines split by topic) add their counts
-- to session settings (ggpin.verify_roles_*); the verdict also fails a run that skipped a part.
-- Plain SQL, so `prisma db execute` could run the concatenation too (it would only see the error).

DO $verify$
DECLARE
  all_roles CONSTANT text[] := ARRAY['ggpin_owner', 'ggpin_api', 'ggpin_fulfillment',
                                     'ggpin_bankfeed', 'ggpin_backup', 'umami'];
  -- Role | may log in | CONNECTION LIMIT (roles.sql; umami stays NOLOGIN until S15).
  role_login CONSTANT text[] := ARRAY['ggpin_owner|t|5', 'ggpin_api|t|40',
    'ggpin_fulfillment|t|20', 'ggpin_bankfeed|t|12', 'ggpin_backup|t|3', 'umami|f|10'];
  -- The bootstrap superuser (POSTGRES_USER): the only superuser, socket only.
  bootstrap CONSTANT text := 'ggpin';
  hba_path CONSTANT text := '/etc/postgresql/pg_hba.conf';
  -- The backup container's fixed address on data-backup (deploy/backup/compose.backup.yml, a constant).
  backup_addr CONSTANT text := '172.30.20.2';
  owner_oid oid;
  fails int := 0;
  checks int := 0;
  rec record;
  row_text text;
  parts text[];
  r text;
  i int;
  lp text;
  want boolean;
  got boolean;
  cnt int;
BEGIN
  -- A new run: the counters of an earlier run in this session start again from zero.
  PERFORM pg_catalog.set_config('ggpin.verify_roles_fails', '0', false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_checks', '0', false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_parts', '', false);
  -- ---- Roles ------------------------------------------------------------------------------------
  FOREACH r IN ARRAY all_roles LOOP
    checks := checks + 1;
    SELECT * INTO rec FROM pg_catalog.pg_roles WHERE rolname = r;
    IF NOT FOUND THEN
      RAISE NOTICE 'verify-roles: FAIL role % does not exist (run roles.sql)', r;
      fails := fails + 1;
      CONTINUE;
    END IF;
    SELECT string_to_array(x, '|') INTO parts FROM unnest(role_login) x WHERE split_part(x, '|', 1) = r;
    IF rec.rolsuper OR rec.rolcreatedb OR rec.rolcreaterole OR rec.rolreplication <> (r = 'ggpin_backup')
       OR rec.rolcanlogin <> (parts[2] = 't') OR rec.rolconnlimit <> parts[3]::int
       OR rec.rolbypassrls <> (r = 'ggpin_backup') THEN
      RAISE NOTICE 'verify-roles: FAIL role % attributes: super=% createdb=% createrole=% replication=% login=% (expected %) connlimit=% (expected %) bypassrls=%',
        r, rec.rolsuper, rec.rolcreatedb, rec.rolcreaterole, rec.rolreplication, rec.rolcanlogin,
        parts[2], rec.rolconnlimit, parts[3], rec.rolbypassrls;
      fails := fails + 1;
    END IF;
  END LOOP;
  -- No other superuser, and no role but ggpin_backup (and the bootstrap superuser) bypasses RLS or
  -- may replicate (D-77 amendment, P11-S9: REPLICATION for pg_basebackup on ggpin_backup only).
  FOR rec IN
    SELECT rolname, rolsuper, rolbypassrls, rolreplication FROM pg_catalog.pg_roles
    WHERE rolname <> bootstrap
      AND (rolsuper OR ((rolbypassrls OR rolreplication) AND rolname <> 'ggpin_backup'))
  LOOP
    RAISE NOTICE 'verify-roles: FAIL role % is superuser=% bypassrls=% replication=% (only % / ggpin_backup may be)',
      rec.rolname, rec.rolsuper, rec.rolbypassrls, rec.rolreplication, bootstrap;
    fails := fails + 1;
  END LOOP;
  checks := checks + 1;
  -- No per-role or per-role-and-database setting (ALTER ROLE ... SET row_security / search_path /
  -- session_replication_role would change what a session sees); only the database-wide one.
  FOR rec IN
    SELECT pg_catalog.pg_get_userbyid(s.setrole) AS role, s.setconfig
    FROM pg_catalog.pg_db_role_setting s WHERE s.setrole <> 0
  LOOP
    RAISE NOTICE 'verify-roles: FAIL role-level setting for %: %', rec.role, rec.setconfig;
    fails := fails + 1;
  END LOOP;
  checks := checks + 1;
  -- Memberships: only ggpin_backup -> pg_read_all_data.
  FOR rec IN
    SELECT g.rolname AS grp, u.rolname AS member
    FROM pg_catalog.pg_auth_members am
    JOIN pg_catalog.pg_roles g ON g.oid = am.roleid
    JOIN pg_catalog.pg_roles u ON u.oid = am.member
    WHERE (u.rolname = ANY (all_roles) OR g.rolname = ANY (all_roles))
      AND NOT (u.rolname = 'ggpin_backup' AND g.rolname = 'pg_read_all_data')
  LOOP
    RAISE NOTICE 'verify-roles: FAIL unexpected membership % in %', rec.member, rec.grp;
    fails := fails + 1;
  END LOOP;
  checks := checks + 1;
  IF NOT pg_catalog.pg_has_role('ggpin_backup', 'pg_read_all_data', 'USAGE') THEN
    RAISE NOTICE 'verify-roles: FAIL ggpin_backup is not a member of pg_read_all_data';
    fails := fails + 1;
  END IF;
  SELECT oid INTO owner_oid FROM pg_catalog.pg_roles WHERE rolname = 'ggpin_owner';

  -- ---- Database and schema ----------------------------------------------------------------------
  checks := checks + 1;
  IF current_database() <> 'ggpin' THEN
    RAISE NOTICE 'verify-roles: FAIL connected to database %, expected ggpin', current_database();
    fails := fails + 1;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_db_role_setting s JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
    WHERE s.setrole = 0 AND d.datname = current_database() AND 'ggpin.env=dev' = ANY (s.setconfig)
  ) THEN
    RAISE NOTICE 'verify-roles: FAIL the database carries the dev marker ggpin.env=dev';
    fails := fails + 1;
  END IF;
  FOR rec IN
    SELECT a.privilege_type
    FROM pg_catalog.pg_database d, LATERAL pg_catalog.aclexplode(d.datacl) a
    WHERE d.datname = current_database() AND a.grantee = 0
  LOOP
    RAISE NOTICE 'verify-roles: FAIL PUBLIC holds % on the database', rec.privilege_type;
    fails := fails + 1;
  END LOOP;
  IF (SELECT d.datacl IS NULL FROM pg_catalog.pg_database d WHERE d.datname = current_database()) THEN
    RAISE NOTICE 'verify-roles: FAIL the database has default privileges (PUBLIC may CONNECT and TEMP)';
    fails := fails + 1;
  END IF;
  FOREACH r IN ARRAY all_roles LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r);
    checks := checks + 3;
    IF pg_catalog.has_database_privilege(r, current_database(), 'CONNECT') <> (r <> 'umami') THEN
      RAISE NOTICE 'verify-roles: FAIL CONNECT on the database for %', r;
      fails := fails + 1;
    END IF;
    IF pg_catalog.has_database_privilege(r, current_database(), 'TEMPORARY')
       OR pg_catalog.has_database_privilege(r, current_database(), 'CREATE') THEN
      RAISE NOTICE 'verify-roles: FAIL % may CREATE or use TEMP in the database', r;
      fails := fails + 1;
    END IF;
    IF pg_catalog.has_schema_privilege(r, 'public', 'CREATE') <> (r = 'ggpin_owner')
       OR pg_catalog.has_schema_privilege(r, 'public', 'USAGE') <> (r <> 'umami') THEN
      RAISE NOTICE 'verify-roles: FAIL schema public privileges of %', r;
      fails := fails + 1;
    END IF;
  END LOOP;
  FOR rec IN
    SELECT a.privilege_type
    FROM pg_catalog.pg_namespace n, LATERAL pg_catalog.aclexplode(n.nspacl) a
    WHERE n.nspname = 'public' AND a.grantee = 0
  LOOP
    RAISE NOTICE 'verify-roles: FAIL PUBLIC holds % on schema public', rec.privilege_type;
    fails := fails + 1;
  END LOOP;

  -- ---- Client authentication: our pg_hba.conf, the superuser never over TCP ---------------------
  checks := checks + 1;
  IF current_setting('hba_file') <> hba_path THEN
    RAISE NOTICE 'verify-roles: FAIL hba_file is %, expected % (postgresql.conf)',
      current_setting('hba_file'), hba_path;
    fails := fails + 1;
  END IF;
  FOR rec IN SELECT line_number, error FROM pg_catalog.pg_hba_file_rules WHERE error IS NOT NULL LOOP
    RAISE NOTICE 'verify-roles: FAIL pg_hba.conf line %: %', rec.line_number, rec.error;
    fails := fails + 1;
  END LOOP;
  checks := checks + 1;
  -- The first TCP rule that can match the superuser must reject it.
  SELECT auth_method INTO lp FROM pg_catalog.pg_hba_file_rules
  WHERE type LIKE 'host%' AND (bootstrap = ANY (user_name) OR 'all' = ANY (user_name))
  ORDER BY rule_number LIMIT 1;
  IF lp IS DISTINCT FROM 'reject' THEN
    RAISE NOTICE 'verify-roles: FAIL the first TCP rule for % is %, expected reject', bootstrap, lp;
    fails := fails + 1;
  END IF;
  -- Every TCP line that lets someone in (code review #4): the four runtime/migrate roles only to
  -- the database ggpin from samenet (the compose networks); ggpin_backup (P11-S9) only to ggpin or
  -- the replication pseudo-database, only from the backup container's single address (/32).
  FOR rec IN
    SELECT line_number, database, user_name, address, netmask FROM pg_catalog.pg_hba_file_rules
    WHERE error IS NULL AND type LIKE 'host%' AND auth_method <> 'reject'
      AND NOT (database = ARRAY['ggpin'] AND address = 'samenet'
        AND user_name <@ ARRAY['ggpin_owner', 'ggpin_api', 'ggpin_fulfillment', 'ggpin_bankfeed'])
      AND NOT (user_name = ARRAY['ggpin_backup'] AND address = backup_addr
        AND netmask = '255.255.255.255'
        AND (database = ARRAY['ggpin'] OR database = ARRAY['replication']))
  LOOP
    RAISE NOTICE 'verify-roles: FAIL pg_hba.conf line % lets in % to % from %/% (expected the runtime roles to ggpin from samenet, or ggpin_backup to ggpin/replication from %/32)',
      rec.line_number, rec.user_name, rec.database, rec.address, rec.netmask, backup_addr;
    fails := fails + 1;
  END LOOP;
  checks := checks + 1;
  -- Over TCP nothing but scram-sha-256 or reject; trust only on the local socket for the superuser;
  -- no line yet for the NOLOGIN role umami, and no line for 'all' users.
  FOR rec IN
    SELECT line_number, type, user_name, auth_method FROM pg_catalog.pg_hba_file_rules
    WHERE error IS NULL AND (
      (type LIKE 'host%' AND auth_method NOT IN ('scram-sha-256', 'reject'))
      OR (type = 'local' AND auth_method NOT IN ('reject')
          AND NOT (auth_method = 'trust' AND user_name = ARRAY[bootstrap]))
      OR (auth_method <> 'reject' AND user_name && ARRAY['umami', 'all']))
  LOOP
    RAISE NOTICE 'verify-roles: FAIL pg_hba.conf line % (% % %)',
      rec.line_number, rec.type, rec.user_name, rec.auth_method;
    fails := fails + 1;
  END LOOP;
  checks := checks + 1;

  -- Add this part's counts to the run (session settings; nothing is written).
  PERFORM pg_catalog.set_config('ggpin.verify_roles_fails',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_fails', true), ''), '0')::int + fails)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_checks',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_checks', true), ''), '0')::int + checks)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_parts',
    COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_parts', true), ''), '') || '1', false);
END
$verify$;
