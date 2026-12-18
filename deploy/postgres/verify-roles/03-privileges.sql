-- verify-roles part 3 of 4: coverage, table, column and sequence privileges. Run all parts in order, then 99-verdict.sql (see
-- 01-roles-hba.sql for who runs it and how). Catalog queries only.
DO $verify$
DECLARE
  runtime CONSTANT text[] := ARRAY['ggpin_api', 'ggpin_fulfillment', 'ggpin_bankfeed'];
  -- Table | ggpin_api | ggpin_fulfillment | ggpin_bankfeed. S=SELECT I=INSERT U=UPDATE D=DELETE,
  -- '-' = none (TRUNCATE, REFERENCES and TRIGGER are always expected to be absent). Table level only;
  -- column grants are listed in expected_columns.
  matrix CONSTANT text[] := ARRAY[
    '_prisma_migrations|-|-|-',
    'AdminSession|SI|-|-',
    'AdminUser|SI|-|-',
    'AuditLog|SI|SI|SI',
    'BankFeedAccount|-|-|SI',
    'BankFeedAuthorization|-|-|SI',
    'BankFeedCursor|-|-|SIU',
    'BankMessage|S|-|SI',
    'BankMessageOutcome|-|-|SI',
    'BankMessageText|S|-|SIU',
    -- Store banners (docs/04 «Bannerlar»): panel CRUD (updates are column grants below).
    'Banner|SID|-|-',
    'BonusCode|-|-|-',
    'BonusRedemption|-|-|-',
    -- D-72 (11), D-106: the admin broadcast (draft insert; updates are column grants below).
    'Broadcast|SI|-|-',
    'Category|S|-|-',
    -- Phase 10 (D-72, D-79): the delivery rewards (grants.sql, merge of main 2026-12-06).
    'CoinEntry|SI|SI|-',
    'CostSnapshot|S|SI|-',
    'DiscountCode|S|-|-',
    'DiscountTier|-|-|-',
    'FragmentSession|-|SIU|-',
    'FulfillmentAttempt|SIU|SIU|-',
    -- The owner's jump limit of the live TON rate: the api appends, the price sync reads.
    'FxJumpLimit|SI|S|-',
    'FxRate|SI|SI|-',
    'LedgerEntry|SI|SI|SI',
    -- K15: the api deletes dead admin login rows a day after they expired (grants.sql).
    'LoginRequest|SIUD|-|-',
    -- D-105: catalog pictures, insert-only (admin upload + public read).
    'MediaAsset|SI|-|-',
    'Order|SIU|SU|-',
    'OrderEvent|SI|SI|-',
    'OrderReward|SI|SI|-',
    'Payment|SIU|-|SI',
    'PaymentIntent|SIU|-|SU',
    'PaymentReview|SU|-|SI',
    'Product|S|S|-',
    'ProductRoute|S|S|-',
    'Quote|SIU|-|-',
    'Setting|S|S|-',
    'Sku|SI|S|-',
    -- D-120: the panel appends supplier key rows, the worker reads them and records its checks.
    'SupplierCredential|SI|S|-',
    'SupplierCredentialCheck|S|SI|-',
    'TonTransfer|S|SIU|-',
    'TopupCard|SIU|-|S',
    'User|SIU|-|-',
    'Voucher|S|SI|-',
    'Wallet|SI|S|S',
    'WalletSnapshot|S|SI|-',
    'WebSession|SIU|-|-'];
  -- Table | column | role | privilege: every column-level grant a runtime role may hold.
  expected_columns CONSTANT text[] := ARRAY[
    'User|id|ggpin_bankfeed|SELECT',
    'User|isBlocked|ggpin_bankfeed|SELECT',
    'User|createdAt|ggpin_bankfeed|SELECT',
    -- Phase 10 (D-79): what the delivery reward decision and its commit-time check read.
    'User|id|ggpin_fulfillment|SELECT',
    'User|referredById|ggpin_fulfillment|SELECT',
    'User|isBlocked|ggpin_fulfillment|SELECT',
    'User|purchaseFrozen|ggpin_fulfillment|SELECT',
    -- D-108: the link to the cost row that priced a supplier order (its supplier code is sent).
    'Quote|id|ggpin_fulfillment|SELECT',
    'Quote|costSnapshotId|ggpin_fulfillment|SELECT',
    'AdminUser|updatedAt|ggpin_api|UPDATE',
    -- p9 admin panel (grants.sql: AdminUser, AdminSession, admin catalog).
    'AdminUser|name|ggpin_api|UPDATE',
    'AdminUser|role|ggpin_api|UPDATE',
    'AdminUser|isActive|ggpin_api|UPDATE',
    'AdminSession|lastUsedAt|ggpin_api|UPDATE',
    'AdminSession|revokedAt|ggpin_api|UPDATE',
    'AdminSession|updatedAt|ggpin_api|UPDATE',
    'Category|nameUz|ggpin_api|UPDATE',
    'Category|nameRu|ggpin_api|UPDATE',
    'Category|sort|ggpin_api|UPDATE',
    'Category|updatedAt|ggpin_api|UPDATE',
    'Product|nameUz|ggpin_api|UPDATE',
    'Product|nameRu|ggpin_api|UPDATE',
    'Product|descriptionUz|ggpin_api|UPDATE',
    'Product|descriptionRu|ggpin_api|UPDATE',
    'Product|helpUz|ggpin_api|UPDATE',
    'Product|helpRu|ggpin_api|UPDATE',
    'Product|regionBadge|ggpin_api|UPDATE',
    'Product|imageUrl|ggpin_api|UPDATE',
    'Product|isActive|ggpin_api|UPDATE',
    'Product|isFeatured|ggpin_api|UPDATE',
    'Product|sort|ggpin_api|UPDATE',
    'Product|updatedAt|ggpin_api|UPDATE',
    'Sku|tab|ggpin_api|UPDATE',
    'Sku|labelUz|ggpin_api|UPDATE',
    'Sku|labelRu|ggpin_api|UPDATE',
    'Sku|quantity|ggpin_api|UPDATE',
    'Sku|supplierSku|ggpin_api|UPDATE',
    'Sku|markupBps|ggpin_api|UPDATE',
    'Sku|minMarginTiyin|ggpin_api|UPDATE',
    'Sku|fixedPriceTiyin|ggpin_api|UPDATE',
    'Sku|isActive|ggpin_api|UPDATE',
    'Sku|sort|ggpin_api|UPDATE',
    'Sku|updatedAt|ggpin_api|UPDATE',
    'ProductRoute|priority|ggpin_api|UPDATE',
    'ProductRoute|isEnabled|ggpin_api|UPDATE',
    'ProductRoute|updatedAt|ggpin_api|UPDATE',
    -- D-72 (11), D-106: the admin broadcast (grants.sql).
    'Broadcast|textUz|ggpin_api|UPDATE',
    'Broadcast|textRu|ggpin_api|UPDATE',
    'Broadcast|audience|ggpin_api|UPDATE',
    'Broadcast|status|ggpin_api|UPDATE',
    'Broadcast|sentCount|ggpin_api|UPDATE',
    'Broadcast|failCount|ggpin_api|UPDATE',
    'Broadcast|blockedCount|ggpin_api|UPDATE',
    'Broadcast|buttonTextUz|ggpin_api|UPDATE',
    'Broadcast|buttonTextRu|ggpin_api|UPDATE',
    'Broadcast|buttonUrl|ggpin_api|UPDATE',
    'Broadcast|cursorUserId|ggpin_api|UPDATE',
    'Broadcast|testSentAt|ggpin_api|UPDATE',
    'Broadcast|startedAt|ggpin_api|UPDATE',
    'Broadcast|finishedAt|ggpin_api|UPDATE',
    'Broadcast|imageSha256|ggpin_api|UPDATE',
    'Broadcast|photoFileId|ggpin_api|UPDATE',
    'Broadcast|updatedAt|ggpin_api|UPDATE',
    -- Store banners (grants.sql).
    'Banner|titleUz|ggpin_api|UPDATE',
    'Banner|titleRu|ggpin_api|UPDATE',
    'Banner|textUz|ggpin_api|UPDATE',
    'Banner|textRu|ggpin_api|UPDATE',
    'Banner|buttonTextUz|ggpin_api|UPDATE',
    'Banner|buttonTextRu|ggpin_api|UPDATE',
    'Banner|href|ggpin_api|UPDATE',
    'Banner|imageSha256|ggpin_api|UPDATE',
    'Banner|icon|ggpin_api|UPDATE',
    'Banner|theme|ggpin_api|UPDATE',
    'Banner|sortOrder|ggpin_api|UPDATE',
    'Banner|isActive|ggpin_api|UPDATE',
    'Banner|updatedAt|ggpin_api|UPDATE',
    -- D-115: the reveal stamp and the INVALID mark of a gift-card code (grants.sql).
    'Voucher|status|ggpin_api|UPDATE',
    'Voucher|revealedAt|ggpin_api|UPDATE',
    'Voucher|updatedAt|ggpin_api|UPDATE',
    'TopupCard|status|ggpin_bankfeed|UPDATE',
    'TopupCard|verifiedAt|ggpin_bankfeed|UPDATE',
    'TopupCard|retiredAt|ggpin_bankfeed|UPDATE',
    'TopupCard|autoCreditPaused|ggpin_bankfeed|UPDATE',
    'TopupCard|updatedAt|ggpin_bankfeed|UPDATE',
    'Wallet|createdAt|ggpin_api|UPDATE',
    'Wallet|createdAt|ggpin_fulfillment|UPDATE',
    'Wallet|createdAt|ggpin_bankfeed|UPDATE'];
  -- Sequence | role allowed USAGE (one row per sequence; '-' = nobody).
  expected_sequences CONSTANT text[] := ARRAY['Order_number_seq|ggpin_api'];
  priv_letters CONSTANT text[] := ARRAY['S:SELECT', 'I:INSERT', 'U:UPDATE', 'D:DELETE'];
  never_privs CONSTANT text[] := ARRAY['TRUNCATE', 'REFERENCES', 'TRIGGER'];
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
  -- ---- Coverage: the matrix names exactly the tables of schema public ----------------------------
  FOR rec IN
    SELECT c.relname, c.relkind
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND NOT EXISTS (SELECT 1 FROM unnest(matrix) m WHERE split_part(m, '|', 1) = c.relname)
  LOOP
    RAISE NOTICE 'verify-roles: FAIL table % (relkind %) has no row in the matrix (new table: decide its grants in grants.sql and here)',
      rec.relname, rec.relkind;
    fails := fails + 1;
  END LOOP;

  -- ---- Table privileges -------------------------------------------------------------------------
  FOREACH row_text IN ARRAY matrix LOOP
    parts := string_to_array(row_text, '|');
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = parts[1] AND c.relkind IN ('r', 'p')
    ) THEN
      RAISE NOTICE 'verify-roles: FAIL matrix table % does not exist', parts[1];
      fails := fails + 1;
      CONTINUE;
    END IF;
    FOR i IN 1 .. array_length(runtime, 1) LOOP
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = runtime[i]);
      FOREACH lp IN ARRAY priv_letters LOOP
        checks := checks + 1;
        want := position(split_part(lp, ':', 1) IN parts[i + 1]) > 0;
        got := pg_catalog.has_table_privilege(runtime[i], format('public.%I', parts[1]),
                                              split_part(lp, ':', 2));
        IF want <> got THEN
          RAISE NOTICE 'verify-roles: FAIL % % on % (expected %, has %)',
            runtime[i], split_part(lp, ':', 2), parts[1], want, got;
          fails := fails + 1;
        END IF;
      END LOOP;
      FOREACH lp IN ARRAY never_privs LOOP
        checks := checks + 1;
        IF pg_catalog.has_table_privilege(runtime[i], format('public.%I', parts[1]), lp) THEN
          RAISE NOTICE 'verify-roles: FAIL % holds % on %', runtime[i], lp, parts[1];
          fails := fails + 1;
        END IF;
      END LOOP;
    END LOOP;
    -- umami and the owner-only roles: nothing granted on ggpin tables (backup reads through
    -- pg_read_all_data, not through a grant).
    FOR rec IN
      SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END
               AS grantee, a.privilege_type
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace,
      LATERAL pg_catalog.aclexplode(c.relacl) a
      WHERE n.nspname = 'public' AND c.relname = parts[1]
        AND a.grantee <> c.relowner
        AND (a.grantee = 0 OR pg_catalog.pg_get_userbyid(a.grantee) <> ALL (runtime))
    LOOP
      RAISE NOTICE 'verify-roles: FAIL % holds % on % (only the runtime roles get grants)',
        rec.grantee, rec.privilege_type, parts[1];
      fails := fails + 1;
    END LOOP;
  END LOOP;

  -- ---- Column privileges: exactly expected_columns -----------------------------------------------
  FOR rec IN
    SELECT c.relname, att.attname,
           CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END AS grantee,
           a.privilege_type
    FROM pg_catalog.pg_attribute att
    JOIN pg_catalog.pg_class c ON c.oid = att.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace,
    LATERAL pg_catalog.aclexplode(att.attacl) a
    WHERE n.nspname = 'public' AND att.attacl IS NOT NULL AND a.grantee <> c.relowner
      AND format('%s|%s|%s|%s', c.relname, att.attname, pg_catalog.pg_get_userbyid(a.grantee),
                 a.privilege_type) <> ALL (expected_columns)
  LOOP
    RAISE NOTICE 'verify-roles: FAIL unexpected column grant % on %.%  to %',
      rec.privilege_type, rec.relname, rec.attname, rec.grantee;
    fails := fails + 1;
  END LOOP;
  FOREACH row_text IN ARRAY expected_columns LOOP
    parts := string_to_array(row_text, '|');
    checks := checks + 1;
    IF NOT pg_catalog.has_column_privilege(parts[3], format('public.%I', parts[1]), parts[2], parts[4]) THEN
      RAISE NOTICE 'verify-roles: FAIL % lacks % on %.%', parts[3], parts[4], parts[1], parts[2];
      fails := fails + 1;
    END IF;
  END LOOP;
  -- bankfeed must not read any other User column (phone, telegramId, names...).
  FOR rec IN
    SELECT att.attname
    FROM pg_catalog.pg_attribute att
    WHERE att.attrelid = 'public."User"'::regclass AND att.attnum > 0 AND NOT att.attisdropped
      AND att.attname NOT IN ('id', 'isBlocked', 'createdAt')
      AND pg_catalog.has_column_privilege('ggpin_bankfeed', att.attrelid, att.attnum, 'SELECT')
  LOOP
    RAISE NOTICE 'verify-roles: FAIL ggpin_bankfeed may read "User".%', rec.attname;
    fails := fails + 1;
  END LOOP;

  -- ---- Sequences ----------------------------------------------------------------------------------
  FOR rec IN
    SELECT c.relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'
      AND NOT EXISTS (SELECT 1 FROM unnest(expected_sequences) s WHERE split_part(s, '|', 1) = c.relname)
  LOOP
    RAISE NOTICE 'verify-roles: FAIL sequence % has no row in expected_sequences', rec.relname;
    fails := fails + 1;
  END LOOP;
  FOREACH row_text IN ARRAY expected_sequences LOOP
    parts := string_to_array(row_text, '|');
    CONTINUE WHEN to_regclass(format('public.%I', parts[1])) IS NULL;
    FOREACH r IN ARRAY runtime LOOP
      checks := checks + 1;
      want := r = parts[2];
      IF pg_catalog.has_sequence_privilege(r, format('public.%I', parts[1]), 'USAGE') <> want
         OR pg_catalog.has_sequence_privilege(r, format('public.%I', parts[1]), 'UPDATE')
         OR pg_catalog.has_sequence_privilege(r, format('public.%I', parts[1]), 'SELECT') THEN
        RAISE NOTICE 'verify-roles: FAIL sequence % privileges of % (USAGE expected %)', parts[1], r, want;
        fails := fails + 1;
      END IF;
    END LOOP;
  END LOOP;

  -- Add this part's counts to the run (session settings; nothing is written).
  PERFORM pg_catalog.set_config('ggpin.verify_roles_fails',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_fails', true), ''), '0')::int + fails)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_checks',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_checks', true), ''), '0')::int + checks)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_parts',
    COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_parts', true), ''), '') || '3', false);
END
$verify$;
