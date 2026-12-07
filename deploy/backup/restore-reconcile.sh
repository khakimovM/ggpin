#!/bin/sh
# Restore reconciliation helper (P11-S9; backup/RESTORE-RECONCILE.md, backup/RESTORE-GATE.md block 4).
# Runs on the host as root, POSIX sh + awk; no database, no network: the blocks hand it files.
#   lost <known> <chain> <out>      block 3a (and 4 again): the outgoing hot-wallet transactions after
#                                   the restore point that the restored database does not know; prints
#                                   the summary line, writes "<txHash> <extMsgHash|->" per unknown one
#   view <old-rows> <open-ids>      block 1b: each quarantined order's old status and old transfers
#   ids <lost> <old-rows>           block 3b: the old orders of the unknown transactions
#   facts-sql <TS> <s0>             block 3b/4: ids on stdin -> SQL (psql's stdin) printing the facts:
#                                   order <id> <status>, adjust <order> <tiyin> <user>, evidence
#                                   <order> <hash>, money <kind> <refType> <refId>, audit <id>
#   annotate <lost> <old-rows> <facts>  block 3b: per unknown transaction the old order, statuses,
#                                   user, net debit, restored|absent|- and the step to take
#   check <dir> <TS> <RP> old|none  block 4: the owner's file against all of the above
# Every refusal prints "STOP: ..." on stderr and exits 1. The unit is the OLD ORDER (code review r6
# #1, #3, r7; security audits R6-M1, r7): an order still in the restored database is never adjusted
# (block 2 decides it), a gone one once (key restore_<TS>_<orderId>), by its old net debit, from its
# old user. Ids reach psql on stdin, never as one argument (r7 M-1: E2BIG past ~5000 orders).
set -eu
umask 077
die() { printf 'STOP: %s\n' "$*" >&2; exit 1; }

lost() {
  [ -s "$1" ] || die "$1 is empty: the restored database knows no TON hash at all (check it by hand)"
  [ -f "$2" ] || die "$2 missing (block 3: the explorer list)"
  # CR, upper-case hex and blank lines are tolerated; anything else is not a transaction line.
  tr -d '\r' <"$2" | tr 'ABCDEF' 'abcdef' | sed '/^[[:space:]]*$/d' >"$3.in"
  if grep -nvE '^[0-9a-f]{64}( [0-9a-f]{64}| -)?$' "$3.in" >&2; then
    rm -f "$3.in"; die "the lines above of $2 are not '<txHash> <extMsgHash or ->' (64 hex each)"
  fi
  d=$(cut -d' ' -f1 "$3.in" | sort | uniq -d | head -n 3)
  [ -z "$d" ] || { rm -f "$3.in"; die "listed twice in $2: $d"; }
  : >"$3"
  awk -v out="$3" 'FILENAME == ARGV[1] { k[$1] = 1; next }
    { if (($1 in k) || ($2 != "-" && $2 != "" && ($2 in k))) m++
      else { l++; print $1, ($2 == "" ? "-" : $2) > out } }
    END { printf "ton-out-after-rp %d matched %d lost %d\n", m + l, m, l }' "$1" "$3.in"
  rm -f "$3.in"
}

view() {
  awk 'FILENAME == ARGV[1] { if ($1 == "O") st[$2] = $3
      if ($1 == "T" && $4 != "-") { st[$4] = $5; tx[$4] = tx[$4] "\n  old transfer tx " $2 " ext " $3 " " $6 " " $9 }
      next }
    NF { printf "order %s old status %s%s\n", $1, (($1 in st) ? st[$1] : "unchanged since the restore point"), tx[$1] }' "$1" "$2"
}

ids() {
  awk 'FILENAME == ARGV[1] { if ($1 == "T" && $4 != "-") { if ($2 != "-") o[$2] = $4; o[$3] = $4 } next }
    ($1 in o) { print o[$1] } ($2 != "-" && ($2 in o)) { print o[$2] }' "$2" "$1" | sort -u
}

facts_sql() {
  case $1 in *[!0-9TZ]* | '') die "TS $1" ;; esac
  case $2 in *[!0-9]* | '') die "s0 $2" ;; esac
  s0="(to_timestamp($2) AT TIME ZONE 'UTC')"
  printf '%s\n' 'CREATE TEMP TABLE f (id text);' 'COPY f FROM STDIN;'
  tr -d '\r' | sed '/^$/d' | sort -u | awk '/^[A-Za-z0-9_-]+$/ && length($0) <= 64 { print; next }
    { print "STOP: not an id: " $0 > "/dev/stderr"; bad = 1 } END { exit bad }' || die 'an id of the file is not an id'
  printf '%s\n' '\.'
  cat <<SQL
SELECT 'order', o."id", o."status" FROM "Order" o WHERE o."id" IN (SELECT id FROM f)
  OR o."id" IN (SELECT e."orderId" FROM "OrderEvent" e WHERE e."createdAt" >= $s0);
SELECT 'adjust', substr(l."refId", ${#1} + 10), -l."amountTiyin", l."userId" FROM "LedgerEntry" l
  WHERE l."kind" = 'ADJUSTMENT' AND l."refType" = 'ADMIN_ACTION' AND l."refId" LIKE 'restore\\_$1\\_%';
SELECT 'evidence', a."orderId", lower(substr(a."externalRef", 5)) FROM "FulfillmentAttempt" a
  WHERE a."adapter"::text = 'RESTORE_EVIDENCE' AND a."externalRef" LIKE 'ton:%' AND a."createdAt" >= $s0;
SELECT 'evidence', l."targetId", lower(v.h) FROM "AuditLog" l
  CROSS JOIN LATERAL (VALUES (l."after" -> 'proof' ->> 'txHash'), (l."after" -> 'proof' ->> 'extMsgHash')) v(h)
  WHERE l."action" = 'ORDER_REVIEW_RESOLVE' AND l."targetType" = 'Order' AND l."createdAt" >= $s0 AND v.h IS NOT NULL;
SELECT 'money', l."kind", l."refType", l."refId" FROM "LedgerEntry" l WHERE l."createdAt" >= $s0;
SELECT 'audit', a."id" FROM "AuditLog" a JOIN f ON f.id = a."id";
SQL
}

annotate() {
  awk 'FILENAME == ARGV[1] { if ($1 == "order") r[$2] = 1; next }
    FILENAME == ARGV[2] { if ($1 != "T") next; x = $2 " " $3 " " $4 " " $5 " " $6 " " $7 " " $8
      if ($2 != "-") w[$2] = x; w[$3] = x; next }
    { x = ($1 in w) ? w[$1] : (($2 != "-" && ($2 in w)) ? w[$2] : "- - - - - - 0")
      split(x, f, " "); d = f[7] + 0
      s = (f[3] == "-") ? "-" : ((f[3] in r) ? "restored" : "absent")
      if (s == "-") h = "unattributable"
      else if (s == "restored") h = "block2"
      else if (f[4] ~ /^(FAILED|CANCELLED|REFUNDED)$/ || d <= 0) h = "netted"
      else if (f[4] == "DELIVERED") h = "adjust"
      else h = "check"
      if (d < 0) d = 0
      printf "%s %s %s %s %s %s %d.%02d %s %s\n", $1, $2, f[3], f[4], f[5], f[6], int(d / 100), d % 100, s, h }' \
    "$3" "$2" "$1"
}

check() {
  R=${1%/} TS=$2 F=${1%/}/restore-reconciled-$2
  [ -f "$F" ] || die "$F missing (RESTORE-RECONCILE.md, step 4)"
  for x in restore-lost-$TS.txt restore-3a-$TS.txt restore-known-$TS.txt restore-chain-tx-$TS.txt restore-db-$TS.txt; do
    [ -f "$R/$x" ] || die "$R/$x missing"
  done
  OR=/dev/null OL=/dev/null
  if [ "$4" = old ]; then
    OR=$R/old-rows-$TS.txt OL=$R/old-lookup-$TS.txt
    if [ ! -f "$OR" ] || [ ! -f "$OL" ]; then die "old data exists: $OR and $OL needed (blocks 1b and 3b)"; fi
  else [ "$4" = none ] || die "mode $4"; fi
  awk -v rp="$3" -v ts="$TS" -v hasold="$([ "$4" = old ] && echo 1 || echo 0)" \
    -v fa="$R/restore-lost-$TS.txt" -v fs="$R/restore-3a-$TS.txt" -v fk="$R/restore-known-$TS.txt" \
    -v fc="$R/restore-chain-tx-$TS.txt" -v fo="$OR" -v fl="$OL" -v fd="$R/restore-db-$TS.txt" -f /dev/stdin \
    "$R/restore-lost-$TS.txt" "$R/restore-3a-$TS.txt" "$R/restore-known-$TS.txt" "$R/restore-chain-tx-$TS.txt" \
    "$OR" "$OL" "$R/restore-db-$TS.txt" "$F" <<'AWK'
function bad(m) { print "STOP: " m > "/dev/stderr"; err = 1 }
function tiyin(s, p) { split(s, p, "."); return p[1] * 100 + p[2] }
function okid(s) { return s ~ /^[A-Za-z0-9_-]+$/ && length(s) <= 64 }
{ sub(/\r$/, "") }
FILENAME == fa { want[$1] = 1; nwant++; next }
FILENAME == fs { summary = $0; next }
FILENAME == fk { onlist[$1] = 1; next }
FILENAME == fc { $0 = tolower($0); if (NF) onlist[$1] = 1; next }
FILENAME == fo {
  if ($1 == "T") { tord[$2] = $4; tord[$3] = $4; if ($4 != "-") ost[$4] = $5; if ($9 == "post" && $2 != "-") post[$2] = 1 }
  else if ($1 == "O") ost[$2] = $3
  else if ($1 == "S") { seenS = 1; sup = $2 + 0 }
  next
}
FILENAME == fl { inol[$1] = 1; lord[$1] = $3; step[$1] = $9; luser[$3] = $6; ldebit[$3] = tiyin($7); next }
FILENAME == fd {
  if ($1 == "order") dbst[$2] = $3
  else if ($1 == "adjust") { adj[$2] = $3 + 0; adjuser[$2] = $4 }
  else if ($1 == "evidence") { nev++; evo[nev] = $2; evh[nev] = $3 }
  else if ($1 == "money") { nm++; mk[nm] = $2; mt[nm] = $3; mr[nm] = $4 }
  else if ($1 == "audit") audit[$2] = 1
  next
}
/^restore-point / { seen0 = (NF == 2 && $2 == rp); if (!seen0) bad("restore-point is not " rp); next }
/^ton-out-after-rp / { seen1 = 1; if ($0 != summary) bad("block 3a now says: " summary); next }
/^lost / {
  t = $2
  if (!(t in want)) bad("lost " t ": not an unknown transaction of block 3a now")
  if (t in got) bad("lost " t ": listed twice"); got[t] = 1; ngot++
  if (hasold && !(t in inol)) { bad("lost " t ": not in old-lookup-" ts ".txt: run block 3b again"); next }
  if (NF == 3 && $3 == "unattributable") { if (hasold && lord[t] != "-") bad("lost " t ": the old data names order " lord[t]); u++; next }
  if (NF != 5 || $3 != "order" || !okid($4) || $5 !~ /^(adjusted|netted|restored|adjusted-manual)$/) { bad("not a lost line: " $0); next }
  id = $4; c = $5
  if (hasold) {
    if (lord[t] != id) bad("lost " t ": the old data names order " lord[t] ", not " id)
    else if (c == "adjusted-manual") bad("order " id ": adjusted-manual only without old data")
    else if ((c == "adjusted" && step[t] !~ /^(adjust|check)$/) || (c == "netted" && step[t] !~ /^(netted|check)$/) || (c == "restored" && step[t] != "block2"))
      bad("order " id ": " c " in the file, block 3b says " step[t])
  } else if (c != "adjusted-manual" && c != "restored") bad("order " id ": " c " needs the old data (without it: adjusted-manual or restored)")
  if ((id in cat) && cat[id] != c) bad("order " id ": both " cat[id] " and " c)
  cat[id] = c
  if (c == "restored" && !(id in dbst)) bad("order " id ": restored, but not in the restored database")
  if (c != "restored" && (id in dbst)) bad("order " id ": in the restored database, so block 2 decides it (not " c ")")
  next
}
/^lost-purchases / { seen2 = 1; lp = $0; next }
/^admin-actions-after-rp [0-9]+ replayed [0-9]+ not-applicable [0-9]+ after-bank [0-9]+$/ { seen3 = 1; aal = $0; next }
/^admin-action [A-Za-z0-9_-]+ (replayed|not-applicable|after-bank)$/ {
  if ($2 in aa) bad("admin-action " $2 ": listed twice"); aa[$2] = $3; na[$3]++
  if ($3 == "replayed" && !($2 in audit)) bad("admin-action " $2 ": replayed, but not in the database")
  if ($3 == "after-bank" && ($2 in audit)) bad("admin-action " $2 ": after-bank, but already in the database")
  next
}
/^bank-messages-after-rp [0-9]+$/ { seen4 = 1; next }
/^fragment-after-rp [0-9]+$/ { seen5 = 1; next }
/^signed-by (OWNER|OPERATOR) [A-Z][A-Z]?[A-Z]?[A-Z]? [0-9][0-9T:Z-]*$/ { seen6 = 1; next }
NF { bad("unknown line: " $0) }
END {
  for (id in cat) {
    if (cat[id] == "netted") n++
    if (cat[id] == "adjusted-manual") { m++; if (!(id in adj)) bad("order " id ": adjusted-manual, no key restore_<TS>_" id " in the ledger") }
    if (cat[id] != "adjusted") continue
    a++
    if (!(id in adj)) bad("order " id ": adjusted in the file, no key restore_<TS>_" id " in the ledger")
    else {
      if (adj[id] != ldebit[id]) bad("order " id ": adjusted by " adj[id] " tiyin, the old net debit is " ldebit[id] + 0)
      if (adjuser[id] != luser[id]) bad("order " id ": adjusted on user " adjuser[id] ", the old order is user " luser[id] "'s")
    }
  }
  for (id in adj) if (cat[id] != "adjusted" && cat[id] != "adjusted-manual") bad("ledger key restore_<TS>_" id ": the file does not say adjusted")
  if (hasold) {
    for (id in dbst) if ((id in ost) && ost[id] == "DELIVERED" && dbst[id] != "DELIVERED") bad("order " id ": DELIVERED in the old data, " dbst[id] " now")
    for (i = 1; i <= nev; i++) if ((evh[i] in tord) && tord[evh[i]] != "-" && tord[evh[i]] != evo[i])
      bad("order " evo[i] ": its evidence " evh[i] " paid order " tord[evh[i]] " in the old data")
    for (x in post) if (!(x in onlist)) bad("the old data has transfer tx " x " after the restore point: not on the explorer list")
    if (!seenS) bad("old-rows-" ts ".txt has no S line (block 1b again)")
    else if (sup > 0) bad(sup " supplier attempts after the restore point in the old data: reconcile them by hand (manual-reconcile)")
  }
  for (i = 1; i <= nm; i++) {
    if (mt[i] == "ADMIN_ACTION" && index(mr[i], "restore_" ts "_") == 1) continue
    if (mt[i] == "ADMIN_ACTION" && aa[mr[i]] == "replayed") continue
    if (mt[i] == "ORDER" && mk[i] == "REFUND" && dbst[mr[i]] ~ /^(REFUNDED|FAILED|CANCELLED)$/) continue
    if (mk[i] == "REFERRAL_BONUS") continue   # granted by a block-2 delivery
    bad("ledger entry after the stop that the file does not explain: " mk[i] " " mt[i] " " mr[i])
  }
  if (ngot != nwant) bad("block 3a has " nwant + 0 " unknown transactions, the file " ngot + 0 " lost lines")
  w = sprintf("lost-purchases %d adjusted %d netted %d manual %d unattributable %d", a + n + m + u, a, n, m, u)
  if (lp != w) bad("want: " w)
  w = sprintf("admin-actions-after-rp %d replayed %d not-applicable %d after-bank %d", na["replayed"] + na["not-applicable"] + na["after-bank"], na["replayed"], na["not-applicable"], na["after-bank"])
  if (seen3 && aal != w) bad("want: " w " (one admin-action line each)")
  if (!(seen0 && seen1 && seen2 && seen3 && seen4 && seen5 && seen6)) bad("a line is missing or malformed (restore-point, ton-out-after-rp, lost-purchases, admin-actions-after-rp, bank-messages-after-rp, fragment-after-rp, signed-by)")
  exit err
}
AWK
}

case ${1:-} in
  lost) [ $# = 4 ] || die 'usage: lost <known> <chain> <out>'; lost "$2" "$3" "$4" ;;
  view) [ $# = 3 ] || die 'usage: view <old-rows> <open-ids>'; view "$2" "$3" ;;
  ids) [ $# = 3 ] || die 'usage: ids <lost> <old-rows>'; ids "$2" "$3" ;;
  facts-sql) [ $# = 3 ] || die 'usage: facts-sql <TS> <s0> <ids'; facts_sql "$2" "$3" ;;
  annotate) [ $# = 4 ] || die 'usage: annotate <lost> <old-rows> <facts>'; annotate "$2" "$3" "$4" ;;
  check) [ $# = 5 ] || die 'usage: check <dir> <TS> <RP> old|none'; check "$2" "$3" "$4" "$5" ;;
  *) die "usage: $0 lost|view|ids|facts-sql|annotate|check ..." ;;
esac
