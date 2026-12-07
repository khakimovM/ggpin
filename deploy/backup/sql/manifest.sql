-- ggpin backup manifest (P11-S9). One tab-separated line per fact, sorted, no secrets and no
-- personal data: row counts per table, ledger/coin sums per kind, a digest of every user's balance
-- and the last applied migration. pg-dump.sh runs it inside the dump's own snapshot and stores the
-- output next to the dump; restore-drill.sh runs it on the restored database and the two outputs
-- must be byte-identical. Needs a role that sees every row (ggpin_backup: pg_read_all_data +
-- BYPASSRLS, or the superuser in a drill). psql -X -At -F '<TAB>' -f manifest.sql
\set ON_ERROR_STOP on

-- Row count of every table in schema public (query_to_xml runs one count per table in this snapshot).
SELECT 'rows', c.relname,
       (xpath('/row/n/text()',
              query_to_xml(format('SELECT count(*) AS n FROM public.%I', c.relname), false, true, '')
       ))[1]::text
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
ORDER BY c.relname COLLATE "C";

-- So'm ledger: count and signed sum (tiyin) per kind, then the grand total.
SELECT 'ledger', "kind"::text, count(*)::text, coalesce(sum("amountTiyin"), 0)::text
FROM "LedgerEntry" GROUP BY "kind" ORDER BY "kind"::text COLLATE "C";
SELECT 'ledger_total', count(*)::text, coalesce(sum("amountTiyin"), 0)::text FROM "LedgerEntry";

-- Every user's balance at once: md5 over "userId:balance" sorted by userId (a single changed or
-- missing entry changes the digest; the digest reveals no balance).
SELECT 'ledger_balances_md5', coalesce(md5(string_agg("userId" || ':' || s::text, ',' ORDER BY "userId" COLLATE "C")), '-')
FROM (SELECT "userId", sum("amountTiyin") AS s FROM "LedgerEntry" GROUP BY "userId") t;

-- Cashback coins (their own ledger).
SELECT 'coins', "kind"::text, count(*)::text, coalesce(sum("coins"), 0)::text
FROM "CoinEntry" GROUP BY "kind" ORDER BY "kind"::text COLLATE "C";
SELECT 'coins_balances_md5', coalesce(md5(string_agg("userId" || ':' || s::text, ',' ORDER BY "userId" COLLATE "C")), '-')
FROM (SELECT "userId", sum("coins") AS s FROM "CoinEntry" GROUP BY "userId") t;

-- Schema version: applied migrations and the newest one.
SELECT 'migrations', count(*)::text, coalesce(max("migration_name"), '-')
FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL;
