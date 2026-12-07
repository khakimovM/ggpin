-- ggpin role verifier, part 5 (P11-S9 fix round 1): WAL retention and the backup network. Same run
-- as 01-04 (one session, catalog only; 99-verdict.sql sums the parts and expects this one too).
--   * No PERMANENT replication slot (security audit M-1). pg_basebackup -X stream uses a temporary
--     slot that ends with its session; a permanent one (made by hand or by a tool) keeps WAL for a
--     consumer that may never come back. Drop it (SELECT pg_drop_replication_slot('<name>')) unless
--     the owner decided otherwise and this file says so.
--   * max_slot_wal_keep_size = 4GB (postgresql.conf): such a slot loses its WAL before pg_wal can
--     fill the disk.
--   * pg_hba.conf (security audit L-1): `host all all <data-backup subnet> reject` exists, after both
--     ggpin_backup lines and before the samenet line, so nothing but the backup container's /32
--     address gets in from data-backup.

DO $verify$
DECLARE
  -- data-backup 172.30.20.0/28 (deploy/backup/compose.backup.yml, a constant).
  backup_net CONSTANT text := '172.30.20.0';
  backup_mask CONSTANT text := '255.255.255.240';
  fails int := 0;
  checks int := 0;
  rec record;
  reject_rule int;
  samenet_rule int;
  backup_last int;
BEGIN
  checks := checks + 1;
  FOR rec IN
    SELECT slot_name, slot_type, active, wal_status FROM pg_catalog.pg_replication_slots WHERE NOT temporary
  LOOP
    RAISE NOTICE 'verify-roles: FAIL permanent replication slot % (type %, active %, wal_status %): no slot is part of the design',
      rec.slot_name, rec.slot_type, rec.active, rec.wal_status;
    fails := fails + 1;
  END LOOP;

  checks := checks + 1;
  IF pg_catalog.current_setting('max_slot_wal_keep_size') <> '4GB' THEN
    RAISE NOTICE 'verify-roles: FAIL max_slot_wal_keep_size is %, expected 4GB (postgresql.conf)',
      pg_catalog.current_setting('max_slot_wal_keep_size');
    fails := fails + 1;
  END IF;

  checks := checks + 1;
  SELECT min(rule_number) INTO reject_rule FROM pg_catalog.pg_hba_file_rules
  WHERE error IS NULL AND type = 'host' AND auth_method = 'reject' AND database = ARRAY['all']
    AND user_name = ARRAY['all'] AND address = backup_net AND netmask = backup_mask;
  SELECT min(rule_number) INTO samenet_rule FROM pg_catalog.pg_hba_file_rules
  WHERE error IS NULL AND type LIKE 'host%' AND address = 'samenet';
  SELECT max(rule_number) INTO backup_last FROM pg_catalog.pg_hba_file_rules
  WHERE error IS NULL AND type LIKE 'host%' AND auth_method <> 'reject' AND 'ggpin_backup' = ANY (user_name);
  IF reject_rule IS NULL THEN
    RAISE NOTICE 'verify-roles: FAIL pg_hba.conf has no `host all all %/% reject` line for data-backup',
      backup_net, backup_mask;
    fails := fails + 1;
  ELSIF samenet_rule IS NOT NULL AND samenet_rule < reject_rule THEN
    RAISE NOTICE 'verify-roles: FAIL pg_hba.conf: the samenet line (rule %) comes before the data-backup reject (rule %)',
      samenet_rule, reject_rule;
    fails := fails + 1;
  ELSIF backup_last IS NULL OR backup_last > reject_rule THEN
    RAISE NOTICE 'verify-roles: FAIL pg_hba.conf: the ggpin_backup lines (last rule %) must come before the data-backup reject (rule %)',
      backup_last, reject_rule;
    fails := fails + 1;
  END IF;

  -- Add this part's counts to the run (session settings; nothing is written).
  PERFORM pg_catalog.set_config('ggpin.verify_roles_fails',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_fails', true), ''), '0')::int + fails)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_checks',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_checks', true), ''), '0')::int + checks)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_parts',
    COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_parts', true), ''), '') || '5', false);
END
$verify$;
