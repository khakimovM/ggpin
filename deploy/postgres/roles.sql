-- ggpin production database roles (P11-S6, F-6). PRODUCTION ONLY: never run against a dev or test
-- database (the guard below refuses a database carrying the dev marker, D-42 / database-identity.ts).
--
-- Who runs it: the bootstrap superuser (POSTGRES_USER `ggpin`), over the container's local socket,
-- ONCE before the first `migrate`, and again after any change to this file (it is idempotent):
--   docker compose -f deploy/compose.prod.yml exec -T postgres \
--     psql -X -v ON_ERROR_STOP=1 -U ggpin -d ggpin < deploy/postgres/roles.sql
-- psql is required (the umami database is created with \gexec: CREATE DATABASE cannot run in a
-- function or a transaction block).
--
-- No password is set here, so none lands in git, a shell history or a log. Every LOGIN role is
-- created without one (it cannot log in over TCP until it has one: pg_hba.conf asks scram-sha-256).
-- The owner then sets each password over a TTY (deploy/vps/README-2.md, S6-F):
--   docker compose -f deploy/compose.prod.yml exec postgres psql -U ggpin -d ggpin
--   ggpin=# \password ggpin_owner        (then ggpin_api, ggpin_fulfillment, ggpin_bankfeed)
-- \password hashes on the client side (scram-sha-256) and never echoes the password.
-- ggpin_backup logs in since P11-S9 (D-77 amendment, 2026-11-30): `\password ggpin_backup` too,
-- the same password in the backup container's pgpass secret (deploy/backup/RESTORE.md).
-- umami stays NOLOGIN without a password until P11-S15 switches it on (this file, pg_hba.conf and
-- the password together).
--
-- Everything up to the umami section runs in ONE transaction (a failure changes nothing); the umami
-- database is created after it, because CREATE DATABASE cannot run inside a transaction block.
--
-- What the roles may do inside the database is NOT here: grants.sql (applied by the migrate step
-- after `prisma migrate deploy`, as ggpin_owner) holds every table/column/sequence grant and the
-- row-level security policies.

\set ON_ERROR_STOP on

BEGIN;

-- ---- Guard: the bootstrap superuser, on the production database --------------------------------
DO $guard$
BEGIN
  IF NOT (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'roles.sql must run as the bootstrap superuser, not %', current_user;
  END IF;
  IF current_database() <> 'ggpin' THEN
    RAISE EXCEPTION 'roles.sql must run in database ggpin, not %', current_database();
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_db_role_setting s
    JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
    WHERE s.setrole = 0
      AND d.datname = current_database()
      AND 'ggpin.env=dev' = ANY (s.setconfig)
  ) THEN
    RAISE EXCEPTION 'database % carries the dev marker: roles.sql is for production only',
      current_database();
  END IF;
END
$guard$;

-- ---- Roles -------------------------------------------------------------------------------------
-- ggpin_owner        owns every table, type, function and _prisma_migrations; DDL; used ONLY by the
--                    one-shot migrate container (prisma migrate deploy + grants.sql).
-- ggpin_api          the api container (and its ops CLI).
-- ggpin_fulfillment  the worker container, WORKER_ROLE=fulfillment (value out).
-- ggpin_bankfeed     the bankfeed container, WORKER_ROLE=bankfeed (value in).
-- ggpin_backup       the backup container (P11-S9): pg_dump reads everything and bypasses RLS
--                    (pg_dump errors otherwise); pg_basebackup needs REPLICATION (PITR base
--                    backups). pg_hba.conf admits it only from the backup container's address.
-- umami              owns the separate `umami` database (P11-S15), nothing in `ggpin`.
-- None is a superuser, none may create databases or roles; only ggpin_backup replicates and
-- bypasses row-level security. ALTER ROLE runs every time, so a drifted attribute is reset.
--
-- CONNECTION LIMIT per role (security audit L-2): one role cannot take every slot of
-- max_connections = 100 (postgresql.conf; 3 more are kept for the superuser). Each process holds
-- one pg pool of at most 10 connections (pg's default, packages/db createPrismaClient), so:
--   ggpin_api          40  the api (10) + ops CLI runs (10 each) + headroom
--   ggpin_fulfillment  20  the worker (10) + a worker CLI (fragment-session-import, ton-selftest)
--   ggpin_bankfeed     12  the bankfeed worker (10) + a reconnect overlap
--   ggpin_owner         5  the migrate container (prisma migrate deploy, then grants.sql)
--   ggpin_backup        3  backup container: ONE db job at a time (db-job flock, backup-lib.sh; the
--                          nightly base, the nightly dump and a pre-deploy dump wait for each other):
--                          pg_basebackup -X stream (2) or pg_dump + its snapshot session (2), plus
--                          the WAL shipper's minute query (1)
--   umami              10  Umami's own pool (P11-S15)
-- Sum 90 <= 97. A role at its limit gets "too many connections for role", not another role's slot.
DO $roles$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('ggpin_owner', true, 5), ('ggpin_api', true, 40), ('ggpin_fulfillment', true, 20),
      ('ggpin_bankfeed', true, 12), ('ggpin_backup', true, 3), ('umami', false, 10)
    ) AS v (name, can_login, conn_limit)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r.name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r.name);
    END IF;
    EXECUTE format(
      'ALTER ROLE %I WITH %s NOSUPERUSER NOCREATEDB NOCREATEROLE %s INHERIT %s CONNECTION LIMIT %s',
      r.name,
      CASE WHEN r.can_login THEN 'LOGIN' ELSE 'NOLOGIN' END,
      CASE WHEN r.name = 'ggpin_backup' THEN 'REPLICATION' ELSE 'NOREPLICATION' END,
      CASE WHEN r.name = 'ggpin_backup' THEN 'BYPASSRLS' ELSE 'NOBYPASSRLS' END,
      r.conn_limit);
    -- No per-role setting (row_security, search_path, session_replication_role ...): a session of
    -- this role sees exactly the server and database defaults.
    EXECUTE format('ALTER ROLE %I RESET ALL', r.name);
    EXECUTE format('ALTER ROLE %I IN DATABASE ggpin RESET ALL', r.name);
  END LOOP;
END
$roles$;

-- No role is a member of another (a runtime role inheriting ggpin_owner would own the tables).
DO $members$
DECLARE
  m record;
BEGIN
  FOR m IN
    SELECT g.rolname AS grp, u.rolname AS member
    FROM pg_catalog.pg_auth_members am
    JOIN pg_catalog.pg_roles g ON g.oid = am.roleid
    JOIN pg_catalog.pg_roles u ON u.oid = am.member
    WHERE u.rolname IN ('ggpin_owner', 'ggpin_api', 'ggpin_fulfillment', 'ggpin_bankfeed',
                        'ggpin_backup', 'umami')
      AND NOT (u.rolname = 'ggpin_backup' AND g.rolname = 'pg_read_all_data')
  LOOP
    EXECUTE format('REVOKE %I FROM %I', m.grp, m.member);
  END LOOP;
END
$members$;

-- pg_dump reads every table and sequence (PG 14+ predefined role); with BYPASSRLS it also sees
-- every LedgerEntry/AuditLog row.
GRANT pg_read_all_data TO ggpin_backup;

-- ---- Database ggpin ----------------------------------------------------------------------------
-- PUBLIC loses CONNECT and TEMPORARY (the PostgreSQL defaults); only our roles connect.
REVOKE ALL ON DATABASE ggpin FROM PUBLIC;
REVOKE ALL ON DATABASE ggpin FROM ggpin_owner, ggpin_api, ggpin_fulfillment, ggpin_bankfeed,
  ggpin_backup, umami;
GRANT CONNECT ON DATABASE ggpin TO ggpin_owner, ggpin_api, ggpin_fulfillment, ggpin_bankfeed,
  ggpin_backup;

-- Schema public: ggpin_owner creates the objects; the others only resolve names in it. PostgreSQL
-- 15+ gives PUBLIC only USAGE here; it is revoked too, so a future role sees nothing by default.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM ggpin_owner, ggpin_api, ggpin_fulfillment, ggpin_bankfeed,
  ggpin_backup, umami;
GRANT USAGE, CREATE ON SCHEMA public TO ggpin_owner;
GRANT USAGE ON SCHEMA public TO ggpin_api, ggpin_fulfillment, ggpin_bankfeed, ggpin_backup;

-- btree_gist (migration p4_wallet_p2p_checks) is created here by the superuser, so the migration's
-- `CREATE EXTENSION IF NOT EXISTS btree_gist` is a no-op and ggpin_owner needs no CREATE on the
-- database.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;

COMMIT;

-- ---- Database umami (P11-S15) ------------------------------------------------------------------
SELECT 'CREATE DATABASE umami OWNER umami'
WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = 'umami')
\gexec
ALTER DATABASE umami OWNER TO umami;
REVOKE ALL ON DATABASE umami FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE umami TO umami;
GRANT CONNECT ON DATABASE umami TO ggpin_backup;

-- ---- Show the result (no secrets: rolpassword is never selected) -------------------------------
SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolcanlogin,
       rolconnlimit,
       (SELECT rolpassword IS NOT NULL FROM pg_catalog.pg_authid a WHERE a.oid = r.oid) AS has_password
FROM pg_catalog.pg_roles r
WHERE rolname IN ('ggpin', 'ggpin_owner', 'ggpin_api', 'ggpin_fulfillment', 'ggpin_bankfeed',
                  'ggpin_backup', 'umami')
ORDER BY rolname;
