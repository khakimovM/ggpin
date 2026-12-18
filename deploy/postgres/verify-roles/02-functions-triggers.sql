-- verify-roles part 2 of 4: functions, server parameters, triggers, ownership. Run all parts in order, then 99-verdict.sql (see
-- 01-roles-hba.sql for who runs it and how). Catalog queries only.
DO $verify$
DECLARE
  runtime CONSTANT text[] := ARRAY['ggpin_api', 'ggpin_fulfillment', 'ggpin_bankfeed'];
  -- Table | trigger | function: every user trigger of schema public (migrations 2-15 and
  -- phase 10: p10_promo, p10_promo_checks, p10_rewards_guard; K1: k1_live_price_db_clock). A trigger
  -- dropped, renamed, added or disabled (ALTER TABLE ... DISABLE TRIGGER: tgenabled <> 'O') turns a
  -- money guard off without any error, so the list is exact.
  expected_triggers CONSTANT text[] := ARRAY[
    'AdminSession|AdminSession_guard|ggpin_admin_session_guard',
    'AuditLog|AuditLog_append_only|ggpin_forbid_mutation',
    'BankMessage|BankMessage_append_only|ggpin_forbid_mutation',
    'BankMessage|BankMessage_card_guard|ggpin_bank_message_card_guard',
    'BankMessageOutcome|BankMessageOutcome_append_only|ggpin_forbid_mutation',
    'BankMessageOutcome|BankMessageOutcome_links_guard|ggpin_bank_message_outcome_links_guard',
    'BankMessageText|BankMessageText_guard|ggpin_bank_message_text_guard',
    'BonusCode|BonusCode_guard|ggpin_bonus_code_guard',
    'BonusCode|BonusCode_used_count_check|ggpin_bonus_code_used_count_check',
    'BonusRedemption|BonusRedemption_append_only|ggpin_forbid_mutation',
    'BonusRedemption|BonusRedemption_reward_check|ggpin_bonus_redemption_reward_check',
    'BonusRedemption|BonusRedemption_stamp|ggpin_bonus_redemption_stamp',
    'CoinEntry|CoinEntry_append_only|ggpin_forbid_mutation',
    'CoinEntry|CoinEntry_bonus_earn_check|ggpin_coin_entry_bonus_earn_check',
    'CoinEntry|CoinEntry_cashback_check|ggpin_coin_entry_cashback_check',
    'CoinEntry|CoinEntry_spend_check|ggpin_coin_entry_spend_check',
    'CostSnapshot|CostSnapshot_live_db_clock|ggpin_live_price_db_clock',
    'CostSnapshot|CostSnapshot_no_update|ggpin_forbid_mutation',
    'DiscountCode|DiscountCode_guard|ggpin_discount_code_guard',
    'DiscountCode|DiscountCode_spend_check|ggpin_discount_code_spend_check',
    'FulfillmentAttempt|FulfillmentAttempt_confirmed_check|ggpin_attempt_confirmed_check',
    'FulfillmentAttempt|FulfillmentAttempt_confirmed_insert_check|ggpin_attempt_confirmed_check',
    'FulfillmentAttempt|FulfillmentAttempt_guard|ggpin_attempt_guard',
    'FulfillmentAttempt|FulfillmentAttempt_no_delete|ggpin_forbid_delete_guard',
    'FulfillmentAttempt|FulfillmentAttempt_restore_evidence_check|ggpin_attempt_restore_evidence_check',
    'FulfillmentAttempt|FulfillmentAttempt_supplier_guard|ggpin_attempt_supplier_guard',
    'FxJumpLimit|FxJumpLimit_no_update|ggpin_forbid_mutation',
    'FxJumpLimit|FxJumpLimit_stamp|ggpin_fx_jump_limit_stamp',
    'FxRate|FxRate_live_db_clock|ggpin_live_price_db_clock',
    'FxRate|FxRate_no_update|ggpin_forbid_mutation',
    'LedgerEntry|LedgerEntry_append_only|ggpin_forbid_mutation',
    'LedgerEntry|LedgerEntry_purchase_order_check|ggpin_ledger_purchase_order_check',
    'LedgerEntry|LedgerEntry_refund_order_check|ggpin_ledger_refund_order_check',
    'LedgerEntry|LedgerEntry_topup_payment_check|ggpin_ledger_topup_payment_check',
    'LedgerEntry|LedgerEntry_bonus_code_check|ggpin_ledger_bonus_code_check',
    'LedgerEntry|LedgerEntry_referral_bonus_check|ggpin_ledger_referral_bonus_check',
    'Order|Order_delivered_refund_audit_check|ggpin_order_delivered_refund_audit_check',
    'Order|Order_immutable_guard|ggpin_order_immutable_guard',
    'Order|Order_no_delete|ggpin_order_no_delete_guard',
    'Order|Order_purchase_ledger_check|ggpin_order_purchase_ledger_check',
    -- Migration 15 (restore_quarantine, owner 2026-12-04).
    'Order|Order_quarantine_audit_check|ggpin_order_quarantine_audit_check',
    'Order|Order_quarantine_exit_check|ggpin_order_quarantine_exit_check',
    'Order|Order_quarantine_guard|ggpin_order_quarantine_guard',
    'Order|Order_refund_ledger_check|ggpin_order_refund_ledger_check',
    'Order|Order_review_audit_check|ggpin_order_review_audit_check',
    'Order|Order_special_transfer_check|ggpin_order_special_transfer_check',
    'Order|Order_status_guard|ggpin_order_status_guard',
    'Order|Order_voucher_delivered_check|ggpin_order_voucher_delivered_check',
    'Order|Order_delivered_reward_check|ggpin_order_delivered_reward_check',
    'Order|Order_discount_code_check|ggpin_order_discount_code_check',
    'OrderEvent|OrderEvent_append_only|ggpin_forbid_mutation',
    'OrderReward|OrderReward_append_only|ggpin_forbid_mutation',
    'OrderReward|OrderReward_delivered_check|ggpin_order_reward_delivered_check',
    'Payment|Payment_card_cap_check|ggpin_payment_card_cap_check',
    'Payment|Payment_card_cap_update_check|ggpin_payment_card_cap_check',
    'Payment|Payment_consistency_guard|ggpin_payment_consistency_guard',
    'Payment|Payment_immutable_guard|ggpin_payment_immutable_guard',
    'PaymentIntent|PaymentIntent_p2p_guard|ggpin_payment_intent_guard',
    'PaymentReview|PaymentReview_immutable_guard|ggpin_payment_review_immutable_guard',
    'Quote|Quote_immutable_guard|ggpin_quote_immutable_guard',
    'Quote|Quote_discount_guard|ggpin_quote_discount_guard',
    'TonTransfer|TonTransfer_guard|ggpin_ton_transfer_guard',
    'TonTransfer|TonTransfer_no_delete|ggpin_forbid_delete_guard',
    -- Migration supplier_credential (D-120); part 7 checks their bodies and tgtype.
    'SupplierCredential|SupplierCredential_append_only|ggpin_forbid_mutation',
    'SupplierCredential|SupplierCredential_guard|ggpin_supplier_credential_guard',
    'SupplierCredentialCheck|SupplierCredentialCheck_append_only|ggpin_forbid_mutation',
    'SupplierCredentialCheck|SupplierCredentialCheck_guard|ggpin_supplier_credential_check_guard',
    'TopupCard|TopupCard_identity_immutable|ggpin_topup_card_identity_guard',
    'User|User_referrer_write_once|ggpin_user_referrer_guard',
    'Voucher|Voucher_guard|ggpin_voucher_guard',
    'Voucher|Voucher_no_delete|ggpin_forbid_delete_guard'];
  -- The only search_path a public function may run with (migrations 10-12; ALTER FUNCTION in 10).
  pinned_path CONSTANT text := 'search_path=public, pg_temp';
  -- md5(prosrc) of ggpin_payment_card_cap_check (migration p11_ledger_links, rounds 6-7).
  card_cap_md5 CONSTANT text := '2de6fce876a1238f3bf8bf987b01b80c';
  -- md5(prosrc) of ggpin_admin_session_guard (migration 14, p9_admin_session_guard; T-2).
  admin_session_guard_md5 CONSTANT text := 'fd359488618131dbb8c16fef01bc3ec3';
  -- Migration 14 (SA L-1): the session CHECK exactly as pg_get_constraintdef prints it on PG 16,
  -- validated, and the guard trigger's tgtype (ROW 1 + BEFORE 2 + INSERT 4 + UPDATE 16 = 23).
  admin_session_check_def CONSTANT text := 'CHECK ((("expiresAt" <= ("createdAt" + ''08:00:00''::interval)) AND ("lastUsedAt" >= "createdAt") AND ("lastUsedAt" <= "expiresAt")))';
  admin_session_guard_tgtype CONSTANT int := 23;
  -- Migration fx_jump_limit: the hard rails of the owner's TON jump limit, 5-30%.
  fx_jump_limit_check_def CONSTANT text := 'CHECK ((("maxJumpBps" >= 500) AND ("maxJumpBps" <= 3000)))';
  con_def text;
  con_valid boolean;
  tg_type int;
  fn_md5 text;
  all_roles CONSTANT text[] := ARRAY['ggpin_owner', 'ggpin_api', 'ggpin_fulfillment',
                                     'ggpin_bankfeed', 'ggpin_backup', 'umami'];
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
  SELECT oid INTO owner_oid FROM pg_catalog.pg_roles WHERE rolname = 'ggpin_owner';
  -- ---- Functions: none runs with its owner's rights ------------------------------------------------
  FOR rec IN
    SELECT p.proname FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
  LOOP
    RAISE NOTICE 'verify-roles: FAIL function public.% is SECURITY DEFINER', rec.proname;
    fails := fails + 1;
  END LOOP;
  checks := checks + 1;
  -- security audit I-1: every function of ours in public (extension members such as btree_gist's
  -- excluded) runs with the pinned search_path, so a TEMP object or a schema earlier in a
  -- session's path can never stand in for a table a trigger reads.
  FOR rec IN
    SELECT p.proname, coalesce(array_to_string(p.proconfig, ';'), '<none>') AS cfg
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                      WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid
                        AND d.deptype = 'e')
      AND (p.proconfig IS NULL OR NOT (pinned_path = ANY (p.proconfig)))
  LOOP
    RAISE NOTICE 'verify-roles: FAIL function public.% has no pinned search_path (%)', rec.proname, rec.cfg;
    fails := fails + 1;
  END LOOP;
  checks := checks + 1;
  -- security audit C2-1 (P11-S6 round 6): the card cap's body, byte for byte (md5 of prosrc as
  -- migration p11_ledger_links writes it), so a CREATE OR REPLACE that drops the isolation check
  -- or the card lock is caught. A later migration that changes the function updates this hash.
  checks := checks + 1;
  SELECT pg_catalog.md5(p.prosrc) INTO fn_md5
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'ggpin_payment_card_cap_check';
  IF fn_md5 IS DISTINCT FROM card_cap_md5 THEN
    RAISE NOTICE 'verify-roles: FAIL function public.ggpin_payment_card_cap_check body differs (md5 %)',
      coalesce(fn_md5, '<missing>');
    fails := fails + 1;
  END IF;
  checks := checks + 1;
  SELECT pg_catalog.md5(p.prosrc) INTO fn_md5
  FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'ggpin_admin_session_guard';
  IF fn_md5 IS DISTINCT FROM admin_session_guard_md5 THEN
    RAISE NOTICE 'verify-roles: FAIL function public.ggpin_admin_session_guard body differs (md5 %)',
      coalesce(fn_md5, '<missing>');
    fails := fails + 1;
  END IF;
  checks := checks + 1;
  SELECT pg_catalog.pg_get_constraintdef(c.oid), c.convalidated INTO con_def, con_valid
  FROM pg_catalog.pg_constraint c
  WHERE c.conname = 'AdminSession_lifetime_check' AND c.conrelid = 'public."AdminSession"'::regclass;
  IF con_def IS DISTINCT FROM admin_session_check_def OR con_valid IS DISTINCT FROM true THEN
    RAISE NOTICE 'verify-roles: FAIL AdminSession_lifetime_check is % (validated %)',
      coalesce(con_def, '<missing>'), coalesce(con_valid::text, '<missing>');
    fails := fails + 1;
  END IF;
  checks := checks + 1;
  SELECT pg_catalog.pg_get_constraintdef(c.oid), c.convalidated INTO con_def, con_valid
  FROM pg_catalog.pg_constraint c
  WHERE c.conname = 'FxJumpLimit_maxJumpBps_check' AND c.conrelid = 'public."FxJumpLimit"'::regclass;
  IF con_def IS DISTINCT FROM fx_jump_limit_check_def OR con_valid IS DISTINCT FROM true THEN
    RAISE NOTICE 'verify-roles: FAIL FxJumpLimit_maxJumpBps_check is % (validated %)',
      coalesce(con_def, '<missing>'), coalesce(con_valid::text, '<missing>');
    fails := fails + 1;
  END IF;
  checks := checks + 1;
  SELECT t.tgtype::int INTO tg_type
  FROM pg_catalog.pg_trigger t
  WHERE t.tgname = 'AdminSession_guard' AND t.tgrelid = 'public."AdminSession"'::regclass;
  IF tg_type IS DISTINCT FROM admin_session_guard_tgtype THEN
    RAISE NOTICE 'verify-roles: FAIL trigger AdminSession_guard tgtype is % (want BEFORE INSERT OR UPDATE FOR EACH ROW = 23)',
      coalesce(tg_type::text, '<missing>');
    fails := fails + 1;
  END IF;

  -- ---- Server parameters and default privileges (security audit L-2, code review #3) ------------
  -- GRANT SET ON PARAMETER session_replication_role (PG 15+) would let a role switch every trigger
  -- off: no parameter is granted to anyone.
  FOR rec IN SELECT pa.parname, pa.paracl::text AS acl FROM pg_catalog.pg_parameter_acl pa LOOP
    RAISE NOTICE 'verify-roles: FAIL parameter % is granted (%)', rec.parname, rec.acl;
    fails := fails + 1;
  END LOOP;
  checks := checks + 1;
  -- ALTER DEFAULT PRIVILEGES would grant a future table without grants.sql deciding it.
  FOR rec IN
    SELECT pg_catalog.pg_get_userbyid(da.defaclrole) AS owner, da.defaclobjtype,
           da.defaclacl::text AS acl
    FROM pg_catalog.pg_default_acl da
    WHERE pg_catalog.pg_get_userbyid(da.defaclrole) = ANY (all_roles)
       OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(da.defaclacl) a
                  WHERE a.grantee = 0 OR pg_catalog.pg_get_userbyid(a.grantee) = ANY (all_roles))
  LOOP
    RAISE NOTICE 'verify-roles: FAIL default privileges of % (type %): %',
      rec.owner, rec.defaclobjtype, rec.acl;
    fails := fails + 1;
  END LOOP;
  checks := checks + 1;

  -- ---- Triggers: exactly expected_triggers, every one enabled ('O') ------------------------------
  FOR rec IN
    WITH live AS (
      SELECT format('%s|%s|%s', c.relname, t.tgname, p.proname) AS tr, t.tgenabled::text AS en
      FROM pg_catalog.pg_trigger t
      JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
      WHERE n.nspname = 'public' AND NOT t.tgisinternal
    )
    SELECT 'unexpected' AS kind, tr, en FROM live WHERE tr <> ALL (expected_triggers)
    UNION ALL
    SELECT 'missing', e, '-' FROM unnest(expected_triggers) e WHERE e NOT IN (SELECT tr FROM live)
    UNION ALL
    SELECT 'disabled', tr, en FROM live WHERE en <> 'O'
  LOOP
    RAISE NOTICE 'verify-roles: FAIL % trigger % (tgenabled %)', rec.kind, rec.tr, rec.en;
    fails := fails + 1;
  END LOOP;
  checks := checks + 1;
  SELECT count(*) INTO cnt
  FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND NOT t.tgisinternal;
  IF cnt <> array_length(expected_triggers, 1) THEN
    RAISE NOTICE 'verify-roles: FAIL % user triggers in public, expected %',
      cnt, array_length(expected_triggers, 1);
    fails := fails + 1;
  END IF;
  checks := checks + 1;

  -- ---- Ownership: ggpin_owner owns every relation; no other ggpin role owns anything -------------
  FOR rec IN
    SELECT c.relname, c.relkind, pg_catalog.pg_get_userbyid(c.relowner) AS owner
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      AND c.relowner IS DISTINCT FROM owner_oid
  LOOP
    RAISE NOTICE 'verify-roles: FAIL % (relkind %) is owned by %, expected ggpin_owner',
      rec.relname, rec.relkind, rec.owner;
    fails := fails + 1;
  END LOOP;
  FOR rec IN
    SELECT 'relation ' || c.relname AS what, pg_catalog.pg_get_userbyid(c.relowner) AS owner
    FROM pg_catalog.pg_class c
    WHERE pg_catalog.pg_get_userbyid(c.relowner) = ANY (runtime || ARRAY['ggpin_backup', 'umami'])
    UNION ALL
    SELECT 'function ' || p.proname, pg_catalog.pg_get_userbyid(p.proowner)
    FROM pg_catalog.pg_proc p
    WHERE pg_catalog.pg_get_userbyid(p.proowner) = ANY (runtime || ARRAY['ggpin_backup', 'umami'])
    UNION ALL
    SELECT 'type ' || t.typname, pg_catalog.pg_get_userbyid(t.typowner)
    FROM pg_catalog.pg_type t
    WHERE pg_catalog.pg_get_userbyid(t.typowner) = ANY (runtime || ARRAY['ggpin_backup', 'umami'])
    UNION ALL
    SELECT 'schema ' || n.nspname, pg_catalog.pg_get_userbyid(n.nspowner)
    FROM pg_catalog.pg_namespace n
    WHERE pg_catalog.pg_get_userbyid(n.nspowner) = ANY (runtime || ARRAY['ggpin_owner', 'ggpin_backup', 'umami'])
    UNION ALL
    SELECT 'database ' || d.datname, pg_catalog.pg_get_userbyid(d.datdba)
    FROM pg_catalog.pg_database d
    WHERE d.datname = current_database()
      AND pg_catalog.pg_get_userbyid(d.datdba) = ANY (all_roles)
  LOOP
    RAISE NOTICE 'verify-roles: FAIL % is owned by %', rec.what, rec.owner;
    fails := fails + 1;
  END LOOP;

  -- Add this part's counts to the run (session settings; nothing is written).
  PERFORM pg_catalog.set_config('ggpin.verify_roles_fails',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_fails', true), ''), '0')::int + fails)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_checks',
    (COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_checks', true), ''), '0')::int + checks)::text, false);
  PERFORM pg_catalog.set_config('ggpin.verify_roles_parts',
    COALESCE(NULLIF(pg_catalog.current_setting('ggpin.verify_roles_parts', true), ''), '') || '2', false);
END
$verify$;
