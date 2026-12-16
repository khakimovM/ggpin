-- verify-roles part 4 of 4: row-level security. Run all parts in order, then 99-verdict.sql (see
-- 01-roles-hba.sql for who runs it and how). Catalog queries only.
DO $verify$
DECLARE
  runtime CONSTANT text[] := ARRAY['ggpin_api', 'ggpin_fulfillment', 'ggpin_bankfeed'];
  -- Table | policy | command | role(s, comma) | USING | WITH CHECK, exactly as pg_get_expr prints
  -- them on PostgreSQL 16 with every run of whitespace folded to one space ('' = none). The
  -- sub-queries name the policy's own table ("LedgerEntry"."refId"): an unqualified column would
  -- print as p."refId" / o."refId" and bind to the sub-query's table.
  expected_policies CONSTANT text[] := ARRAY[
    'AuditLog|audit_insert_api|INSERT|ggpin_api||true',
    'AuditLog|audit_insert_bankfeed|INSERT|ggpin_bankfeed||(("actorType" = ''SYSTEM''::text) AND ("actorId" IS NULL) AND (ip IS NULL) AND (((action = ANY (ARRAY[''CARD_PAUSE''::text, ''CARD_RETIRE_DRAINED''::text])) AND ("targetType" = ''TopupCard''::text)) OR ((action = ''PAYMENT_RECONCILE''::text) AND ("targetType" = ''PaymentReconcileDay''::text))))',
    'AuditLog|audit_insert_fulfillment|INSERT|ggpin_fulfillment||(("actorType" = ''SYSTEM''::text) AND ("actorId" IS NULL) AND (ip IS NULL) AND (action = ''ORDER_REVIEW_RESOLVE''::text) AND ("targetType" = ''Order''::text) AND ((after ->> ''resolver''::text) = ''reconciler''::text) AND ((after -> ''operator''::text) = ''null''::jsonb) AND ((after -> ''osUser''::text) = ''null''::jsonb) AND ((after -> ''otpVerified''::text) = ''null''::jsonb) AND (((((after -> ''proof''::text) ->> ''kind''::text) = ''TON_TX''::text) AND (((after -> ''proof''::text) - ARRAY[''kind''::text, ''extMsgHash''::text, ''walletAddress''::text, ''txHash''::text, ''lt''::text, ''reason''::text]) = ''{}''::jsonb)) OR ((((after -> ''proof''::text) ->> ''kind''::text) = ''TON_NOT_SENT''::text) AND (((after -> ''proof''::text) - ARRAY[''kind''::text, ''extMsgHash''::text, ''walletAddress''::text, ''seqno''::text, ''validUntil''::text, ''checkedSeqno''::text, ''checkedAt''::text, ''reason''::text]) = ''{}''::jsonb)) OR ((((after -> ''proof''::text) ->> ''kind''::text) = ''SUPPLIER_STATUS''::text) AND (((after -> ''proof''::text) - ARRAY[''kind''::text, ''adapter''::text, ''supplierOrderId''::text, ''status''::text, ''observedAt''::text, ''reason''::text]) = ''{}''::jsonb) AND (EXISTS ( SELECT 1 FROM "FulfillmentAttempt" a WHERE ((a."orderId" = "AuditLog"."targetId") AND (a.adapter = (("AuditLog".after -> ''proof''::text) ->> ''adapter''::text)) AND (a."supplierOrderId" = (("AuditLog".after -> ''proof''::text) ->> ''supplierOrderId''::text)) AND (((a.status = ''FAILED''::"AttemptStatus") AND ((("AuditLog".after -> ''proof''::text) ->> ''status''::text) = ANY (ARRAY[''FAILED''::text, ''REFUNDED''::text]))) OR ((a.status = ''CONFIRMED''::"AttemptStatus") AND ((("AuditLog".after -> ''proof''::text) ->> ''status''::text) = ''COMPLETED''::text)))))))))',
    'AuditLog|audit_select|SELECT|ggpin_api,ggpin_bankfeed,ggpin_fulfillment|true|',
    -- Phase 10 (D-79 (5)): the cashback coins (grants.sql, merge of main 2026-12-06); the api writes
    -- only the cashback EARN its deliveries decided, as fulfillment does (security audit L-2).
    'CoinEntry|coin_insert_api|INSERT|ggpin_api||((kind = ''EARN''::"CoinKind") AND ("refType" = ''ORDER''::text) AND (EXISTS ( SELECT 1 FROM ("OrderReward" r JOIN "Order" o ON ((o.id = r."orderId"))) WHERE ((r."orderId" = "CoinEntry"."refId") AND (r."buyerId" = "CoinEntry"."userId") AND (r."cashbackCoins" = "CoinEntry".coins) AND (o.status = ''DELIVERED''::"OrderStatus")))))',
    'CoinEntry|coin_insert_fulfillment|INSERT|ggpin_fulfillment||((kind = ''EARN''::"CoinKind") AND ("refType" = ''ORDER''::text) AND (EXISTS ( SELECT 1 FROM ("OrderReward" r JOIN "Order" o ON ((o.id = r."orderId"))) WHERE ((r."orderId" = "CoinEntry"."refId") AND (r."buyerId" = "CoinEntry"."userId") AND (r."cashbackCoins" = "CoinEntry".coins) AND (o.status = ''DELIVERED''::"OrderStatus")))))',
    'CoinEntry|coin_select|SELECT|ggpin_api,ggpin_fulfillment|true|',
    'FulfillmentAttempt|attempt_insert_api|INSERT|ggpin_api||(adapter = ''RESTORE_EVIDENCE''::text)',
    'FulfillmentAttempt|attempt_insert_fulfillment|INSERT|ggpin_fulfillment||(adapter <> ''RESTORE_EVIDENCE''::text)',
    'FulfillmentAttempt|attempt_select|SELECT|ggpin_api,ggpin_fulfillment|true|',
    'FulfillmentAttempt|attempt_update|UPDATE|ggpin_api,ggpin_fulfillment|true|true',
    -- FxRate (security audit M-1, L-1, K1): the api writes only what `fx:set` writes, fulfillment
    -- never 'manual' nor a derived row with an owner's parent; both stamped within 5 s of the
    -- database clock (grants.sql).
    'FxRate|fx_insert_api|INSERT|ggpin_api||((abs(EXTRACT(epoch FROM ("createdAt" - timezone(''UTC''::text, clock_timestamp())))) <= (5)::numeric) AND (((source = ''manual''::text) AND (pair = ANY (ARRAY[''USDT_UZS''::text, ''TON_USDT''::text]))) OR ((pair = ''TON_UZS''::text) AND (source ~ ''^derived:[A-Za-z0-9_-]+\*[A-Za-z0-9_-]+$''::text) AND (EXISTS ( SELECT 1 FROM ("FxRate" a JOIN "FxRate" b ON (((b.id = split_part(substr("FxRate".source, 9), ''*''::text, 2)) AND (b.pair = ''USDT_UZS''::text) AND ((b.source = ''manual''::text) OR starts_with(b.source, ''live:''::text))))) WHERE ((a.id = split_part(substr("FxRate".source, 9), ''*''::text, 1)) AND (a.pair = ''TON_USDT''::text) AND ((a.source = ''manual''::text) OR starts_with(a.source, ''live:''::text)) AND ((a.source = ''manual''::text) OR (b.source = ''manual''::text))))))))',
    'FxRate|fx_insert_fulfillment|INSERT|ggpin_fulfillment||((abs(EXTRACT(epoch FROM ("createdAt" - timezone(''UTC''::text, clock_timestamp())))) <= (5)::numeric) AND (source <> ''manual''::text) AND (NOT (starts_with(source, ''derived:''::text) AND (EXISTS ( SELECT 1 FROM "FxRate" m WHERE ((m.source = ''manual''::text) AND (m.id = ANY (ARRAY[split_part(substr("FxRate".source, 9), ''*''::text, 1), split_part(substr("FxRate".source, 9), ''*''::text, 2)]))))))))',
    'FxRate|fx_select|SELECT|ggpin_api,ggpin_fulfillment|true|',
    'LedgerEntry|ledger_insert_api|INSERT|ggpin_api||true',
    'LedgerEntry|ledger_insert_bankfeed|INSERT|ggpin_bankfeed||((kind = ''TOPUP''::"LedgerKind") AND ("refType" = ''PAYMENT''::text) AND (EXISTS ( SELECT 1 FROM "Payment" p WHERE ((p.id = "LedgerEntry"."refId") AND (p."userId" = "LedgerEntry"."userId") AND (p."amountTiyin" = "LedgerEntry"."amountTiyin") AND (p.status = ''CONFIRMED''::"PaymentStatus") AND (p."intentId" IS NOT NULL)))))',
    -- Phase 10 (D-79): fulfillment also writes the inviter's REFERRAL_BONUS of a DELIVERED order,
    -- exactly as its OrderReward decided (grants.sql, merge of main 2026-12-06).
    'LedgerEntry|ledger_insert_fulfillment|INSERT|ggpin_fulfillment||(((kind = ''REFUND''::"LedgerKind") AND ("refType" = ''ORDER''::text) AND (EXISTS ( SELECT 1 FROM "Order" o WHERE ((o.id = "LedgerEntry"."refId") AND (o."userId" = "LedgerEntry"."userId") AND ((o."priceTiyin" - o."discountTiyin") = "LedgerEntry"."amountTiyin") AND (o.status = ''REFUNDED''::"OrderStatus"))))) OR ((kind = ''REFERRAL_BONUS''::"LedgerKind") AND ("refType" = ''REFERRAL''::text) AND (EXISTS ( SELECT 1 FROM ("OrderReward" r JOIN "Order" o ON ((o.id = r."orderId"))) WHERE ((r."orderId" = "LedgerEntry"."refId") AND (r."referrerId" = "LedgerEntry"."userId") AND (r."referralTiyin" = "LedgerEntry"."amountTiyin") AND (o.status = ''DELIVERED''::"OrderStatus"))))))',
    'LedgerEntry|ledger_select|SELECT|ggpin_api,ggpin_bankfeed,ggpin_fulfillment|true|',
    'Payment|payment_insert_api|INSERT|ggpin_api||true',
    'Payment|payment_insert_bankfeed|INSERT|ggpin_bankfeed||((provider = ''P2P_CARD''::"PaymentProviderCode") AND (status = ''CONFIRMED''::"PaymentStatus") AND ("intentId" IS NOT NULL) AND ("bankMessageId" IS NOT NULL) AND ("reviewId" IS NULL) AND (EXISTS ( SELECT 1 FROM "PaymentIntent" i WHERE ((i.id = "Payment"."intentId") AND (i.status = ANY (ARRAY[''PENDING''::"IntentStatus", ''EXPIRED''::"IntentStatus"])) AND (timezone(''UTC''::text, now()) <= i."reservedUntil")))))',
    'Payment|payment_select|SELECT|ggpin_api,ggpin_bankfeed|true|',
    'Payment|payment_update_api|UPDATE|ggpin_api|true|true'];
  rls_tables CONSTANT text[] := ARRAY['AuditLog', 'CoinEntry', 'FulfillmentAttempt', 'FxRate',
                                       'LedgerEntry', 'Payment'];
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
  -- ---- Row-level security -------------------------------------------------------------------------
  FOR rec IN
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND (c.relrowsecurity <> (c.relname = ANY (rls_tables)) OR c.relforcerowsecurity)
  LOOP
    RAISE NOTICE 'verify-roles: FAIL row security on % is % (force %)',
      rec.relname, rec.relrowsecurity, rec.relforcerowsecurity;
    fails := fails + 1;
  END LOOP;
  FOR rec IN
    WITH live AS (
      SELECT format('%s|%s|%s|%s|%s|%s', c.relname, pol.polname,
               CASE pol.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE'
                               WHEN 'd' THEN 'DELETE' ELSE 'ALL' END,
               (SELECT string_agg(pg_catalog.pg_get_userbyid(x), ',' ORDER BY pg_catalog.pg_get_userbyid(x))
                FROM unnest(pol.polroles) x),
               regexp_replace(coalesce(pg_catalog.pg_get_expr(pol.polqual, pol.polrelid), ''), '\s+', ' ', 'g'),
               regexp_replace(coalesce(pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid), ''), '\s+', ' ', 'g')
             ) || CASE WHEN pol.polpermissive THEN '' ELSE ' (RESTRICTIVE)' END AS p
      FROM pg_catalog.pg_policy pol
      JOIN pg_catalog.pg_class c ON c.oid = pol.polrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
    )
    SELECT 'unexpected' AS kind, p FROM live WHERE p <> ALL (expected_policies)
    UNION ALL
    SELECT 'missing', e FROM unnest(expected_policies) e WHERE e NOT IN (SELECT p FROM live)
  LOOP
    RAISE NOTICE 'verify-roles: FAIL % policy %', rec.kind, rec.p;
    fails := fails + 1;
  END LOOP;
  -- The silent-empty-read guard, independent of the policy texts above: each runtime role that may
  -- SELECT an RLS table has a permissive SELECT (or ALL) policy whose USING is exactly true.
  FOREACH r IN ARRAY runtime LOOP
    FOREACH lp IN ARRAY rls_tables LOOP
      CONTINUE WHEN NOT pg_catalog.has_table_privilege(r, format('public.%I', lp), 'SELECT');
      checks := checks + 1;
      SELECT count(*) INTO cnt
      FROM pg_catalog.pg_policy pol
      WHERE pol.polrelid = format('public.%I', lp)::regclass AND pol.polpermissive
        AND pol.polcmd IN ('r', '*')
        AND pg_catalog.pg_get_expr(pol.polqual, pol.polrelid) = 'true'
        AND (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = r) = ANY (pol.polroles);
      IF cnt = 0 THEN
        RAISE NOTICE 'verify-roles: FAIL % has no SELECT policy USING (true) on % (rows would be hidden without an error)',
          r, lp;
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
    COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_parts', true), ''), '') || '4', false);
END
$verify$;
