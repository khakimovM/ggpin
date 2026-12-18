# ggpin disaster restore (P11-S9)

Wiring, secrets, the drill and the dead-man: [RESTORE.md](RESTORE.md). The B2 bucket: [B2.md](B2.md).

Decide first: **logical dump** (simple, up to 24 h lost) or **PITR** (to the minute). Either way the
database goes back in time while the money did not: a TON transfer or a Fragment purchase made after
the restore point is gone from the tables, and its order looks unpaid-out again. So every restore
writes the quarantine marker `/etc/<project>/restore-quarantine` as its FIRST step (deploy.sh,
rollback.sh and the preflight then refuse; the monitor shows «🟡 Restore karantini …», and «🔴 …
buzildi» if worker or bankfeed run), and worker and bank feed stay stopped until the owner has
decided every open order ([RESTORE-GATE.md](RESTORE-GATE.md); security audit D-H1). Money moved since the
restore point is reconciled by hand too ([RESTORE-RECONCILE.md](RESTORE-RECONCILE.md), docs/05 runbook).

One root shell for everything, opened with `sudo --preserve-env=SSH_CONNECTION -s` (the ops CLI
records SSH_CONNECTION and SUDO_USER, deploy/vps/README-2.md) and then `tmux new -s restore`: an
SSH drop must not take the shell, its variables and the release lock (fd 9) with it (`tmux attach
-t restore`; RESTORE-GATE.md "After an SSH drop"). `G`, `D`, `E` are the compose project, the deploy
directory and its compose env; the rehearsal runs these blocks with its own.

**The backup image on a new host.** `BACKUP_IMAGE` is a private registry digest
(deploy/vps/README-5.md): a rebuilt or new VPS needs the registry read token (`read:packages`,
RELEASE.md §1.4) before `restore-fetch.sh` can run. Keep that token in the owner's offline kit, or
keep a `docker save "$BACKUP_IMAGE" | gzip` archive (plus its `docker image inspect -f '{{.Id}}'`
written down at save time) beside the restic password; after `docker load` the id must match.

## PITR (default; RPO ~0 with the server up, <= ~2 min if it is lost)

Block 1: marker, final WAL, fetch, prepare, start the restored server (it does not archive):

```bash
G=ggpin D=/opt/ggpin E=/etc/ggpin/compose.env
date -u +%Y-%m-%dT%H:%M:%SZ | install -m 0600 -o root -g root /dev/stdin "$(dirname "$E")/restore-quarantine"
L9=/var/lib/$G/releases/lock   # deploy.sh's lock; missing on a host where no deploy ran yet
if [ ! -d "${L9%/*}" ]; then echo "STOP: ${L9%/*} missing: install -d -m 0700 ${L9%/*}, then start again"
elif ! { exec 9>"$L9" && flock -n 9; }; then echo "STOP: a deploy or rollback of $G is running"; fi
C="docker compose -p $G --env-file $E"
P="$C -f $D/compose.prod.yml -f $D/backup/compose.backup.yml -f $D/backup/compose.pitr.yml"
BACKUP_IMAGE=$(awk 'index($0, "BACKUP_IMAGE=") == 1 { v = substr($0, 14) } END { print v }' "$E")
TS=$(date -u +%Y%m%dT%H%M%SZ) T0=$(date -u +%s) RV=${G}_pgdata_restored PV=${G}_pitr ok=1 LAST='' RP=''
flock -n 9 || { echo "STOP: the release lock is not held by this shell"; ok=0; }
for v in "$RV" "$PV"; do docker volume inspect "$v" >/dev/null 2>&1 && { echo "STOP: $v exists"; ok=0; }; done
if [ $ok = 1 ]; then
  $C stop proxy api web admin worker bankfeed         # nothing writes, nothing pays
  w=$($C ps --status running --status restarting -q worker bankfeed) || { echo 'STOP: compose ps failed'; ok=0; }
  [ -z "$w" ] || { echo 'STOP: worker or bankfeed still running'; ok=0; }
fi
if [ $ok = 1 ]; then
  # Server still up: close the current segment, wait until it is archived, ship it (a failure here
  # costs RPO, not the restore: up to archive_timeout + one ship interval, ~2 min).
  q() { $C exec -T postgres psql -X -At -U ggpin -d ggpin -c "$1"; }
  seg=$(q 'SELECT pg_walfile_name(pg_switch_wal() - 1)') n=0
  until [ "$(q "SELECT last_archived_wal >= '$seg' FROM pg_stat_archiver")" = t ] || [ $n -ge 60 ]; do
    sleep 1; n=$((n + 1))
  done
  { [ $n -lt 60 ] && $C exec -T backup /opt/backup/bin/wal-ship.sh; } || echo 'WARN: final WAL not shipped'
  $C stop backup postgres
  docker volume create "$PV" && docker volume create "$RV" &&
    docker run --rm --pull never --network none --user 0:0 -v "$PV:/v" -v "$RV:/w" \
      --entrypoint chown "$BACKUP_IMAGE" 70:70 /v /w || ok=0
fi
# To a point in time instead of the end of the archive: add '2026-12-01 10:15:00+00' (UTC) after /pgdata.
[ $ok = 1 ] && { $C run --rm --no-deps -v "$PV:/pitr" backup-restore /opt/backup/bin/restore-fetch.sh base /pitr latest &&
  $C run --rm --no-deps -v "$PV:/pitr" backup-restore /opt/backup/bin/restore-fetch.sh wal /pitr latest &&
  prep=$($C run --rm --no-deps -v "$PV:/pitr" -v "$RV:/pgdata" backup-restore /opt/backup/bin/pitr-prepare.sh /pitr /pgdata) &&
  echo "$prep" && LAST=$(printf '%s\n' "$prep" | sed -n 's/.*expected-last=\([0-9A-F-]*\).*/\1/p') &&
  [ -n "$LAST" ] && $P up -d --no-deps postgres; } || ok=0
n=0   # recovery: at most 30 min, then STOP
while [ $ok = 1 ] && [ "$($P exec -T postgres psql -X -At -U ggpin -d ggpin -c 'SELECT pg_is_in_recovery()' 2>/dev/null)" != f ]; do
  [ -n "$($P ps --status running -q postgres)" ] || ok=0   # exited: $P logs postgres
  n=$((n + 1)); [ $n -lt 900 ] || { echo 'STOP: recovery takes over 30 min'; ok=0; }
  sleep 2
done
# The replay must end in the newest archived segment (unless a target time stops it earlier):
# a shorter replay is a hole in the archive that postgres took for its end (code review #4).
if [ $ok = 1 ] && [ "$LAST" != - ]; then
  r=$($P exec -T postgres psql -X -At -U ggpin -d ggpin -c 'SELECT pg_walfile_name(pg_last_wal_replay_lsn())')
  [ "${r#????????}" = "${LAST#????????}" ] || { echo "STOP: replay ended in $r, the archive goes to $LAST"; ok=0; }
fi
# The restore point for the quarantine's --before: the later of the last replayed commit and the
# newest restored order, + 1 s (UTC); set only when everything above passed.
[ $ok = 1 ] && RP=$($P exec -T postgres psql -X -At -U ggpin -d ggpin -c \
  "SELECT to_char(greatest(pg_last_xact_replay_timestamp() AT TIME ZONE 'UTC', (SELECT max(\"createdAt\") FROM \"Order\")) + interval '1 second', 'YYYY-MM-DD\"T\"HH24:MI:SS\"+00:00\"')")
[ $ok = 1 ] && [ -z "$RP" ] && { echo 'STOP: no restore point'; ok=0; }
[ $ok = 1 ] && echo "recovered and promoted after $(($(date -u +%s) - T0)) s, restore point $RP" || echo 'STOP: see above, then "Back out"'
[ $ok = 1 ] && $P exec -T postgres psql -X -q -At -F "$(printf '\t')" -U ggpin -d ggpin <"$D/backup/sql/manifest.sql"
```

`compose.pitr.yml` mounts `<project>_pgdata_restored` as the data directory and `<project>_pitr` at
`/pitr` (read-only), starts `postgres` itself (no initdb: an empty or half-prepared volume never
becomes a new empty cluster), never restarts it, and has no archive settings: the restored timeline
reaches the production archive only after the checks. Check the manifest and the money (ledger
sums, the newest orders and payments against the bank and TON history) before block 2.

Block 2: the restored data becomes the live `pgdata`, the old data stays in
`<project>_pgdata_before_pitr_<TS>`, the new timeline's `.history` file goes into the archive
(security audit D-M2), and a fresh base backup must succeed. One subshell with `set -e`, never inside
an `&&`/`||` list (bash ignores `set -e` there): any failed step stops it.

```bash
(
  set -eo pipefail
  : "${G:?same root shell as block 1}" "${D:?}" "${E:?}" "${C:?}" "${P:?}" "${TS:?}" "${RV:?}" "${PV:?}" "${BACKUP_IMAGE:?}"
  BV=${G}_pgdata_before_pitr_$TS
  run() { docker run --rm --pull never --network none "$@"; }
  [ "$($P exec -T postgres psql -X -At -U ggpin -d ggpin -c 'SELECT pg_is_in_recovery()')" = f ]
  $P exec -T postgres psql -X -q -U ggpin -d ggpin -c 'ALTER SYSTEM RESET restore_command' \
    -c 'ALTER SYSTEM RESET recovery_target_time' -c 'ALTER SYSTEM RESET recovery_target_action' \
    -c 'ALTER SYSTEM RESET archive_mode'
  $P stop postgres
  if docker volume inspect "$BV" >/dev/null 2>&1; then echo "STOP: $BV exists"; exit 1; fi
  run --user 70:70 -v "${G}_pgdata:/d:ro" -v "$RV:/r:ro" --entrypoint sh "$BACKUP_IMAGE" /opt/backup/bin/pitr-check.sh guard /d /r
  docker volume create "$BV" >/dev/null
  run --user 0:0 -v "${G}_pgdata:/from:ro" -v "$BV:/to" --entrypoint sh "$BACKUP_IMAGE" -c 'cp -a /from/. /to/'
  run --user 0:0 -v "${G}_pgdata:/a:ro" -v "$BV:/b:ro" --entrypoint sh "$BACKUP_IMAGE" /opt/backup/bin/pitr-check.sh same /a /b
  run --user 0:0 -v "${G}_pgdata:/d" -v "$RV:/r:ro" --entrypoint sh "$BACKUP_IMAGE" -c 'find /d -mindepth 1 -delete && cp -a /r/. /d/'
  run --user 0:0 -v "${G}_pgdata:/a:ro" -v "$RV:/b:ro" --entrypoint sh "$BACKUP_IMAGE" /opt/backup/bin/pitr-check.sh same /a /b
  $C up -d --wait postgres
  $C up -d backup
  $C exec -T postgres sh -c 'cd /var/lib/postgresql/data/pg_wal && for h in *.history; do sh /opt/backup/archive-wal.sh "$h" "$h"; done'
  $C exec -T backup /opt/backup/bin/wal-ship.sh
  TL=$(printf '%08X' "$($C exec -T postgres psql -X -At -U ggpin -d ggpin -c 'SELECT timeline_id FROM pg_control_checkpoint()')")
  $C run --rm --no-deps backup-restore restic ls --no-cache latest --tag wal --host "$G" | grep "/$TL.history.gz\$" >/dev/null
  $C exec -T backup /opt/backup/bin/pg-basebackup.sh
  docker volume rm "$PV" "$RV" >/dev/null
)
if [ $? = 0 ]; then echo 'switched, history archived, base backup taken: now "Before up"'
else echo 'STOP: see above, then "Back out"'; fi
```

For an older point: the base taken before it plus a wal snapshot taken after it (`$C run --rm
--no-deps backup-restore restic snapshots --tag wal`): `restore-fetch.sh base|wal /pitr <id>`.

### Back out (after a STOP)

- **Release lock busy** (`STOP: a deploy or rollback of … is running`): nothing was touched; wait
  until that deploy/rollback has finished, keep the marker, open a new root shell and start again.
  `STOP: /var/lib/<project>/releases missing`: no deploy ever ran on this host; create it as the
  message says (deploy.sh makes the same directory) and start again.
- **Block 1** (live `pgdata` untouched, nothing went back in time): `$P rm -sf postgres; docker
volume rm "$RV" "$PV"`, `$C up -d postgres backup`, then the marker goes (`rm
/etc/<project>/restore-quarantine`) and `$C up -d`.
- **Block 2 before the copy into `pgdata`** (guard, free space, the first copy): `$C up -d postgres
backup`; remove `$BV` if it was created; fix the cause; block 2 again.
- **Block 2 after `find /d ... -delete`**: put the old data back (`docker run --rm --pull never
--network none --user 0:0 -v "${G}_pgdata:/d" -v "$BV:/b:ro" --entrypoint sh "$BACKUP_IMAGE" -c
'find /d -mindepth 1 -delete && cp -a /b/. /d/'`), then as for block 1.
- **Block 2 after `$C up -d --wait postgres`**: the live data is the restored one; fix the cause,
  run the rest of block 2 by hand, then "Before `up`". The marker stays.

The `*_before_pitr_<TS>` and `*_before_restore_<TS>` volumes are the way back: they stay until the
restored system has run 7 days AND a drill after the restore passed; then the owner removes them.

## Logical dump

The restored cluster is a NEW one: its WAL file names start again at 1 and would clash with the old
archive (archive-wal.sh refuses a name it holds with other content, code review #3). So the old data
AND the old WAL archive go aside, the backup state pointing into the old archive is cleared, and a
fresh base backup is the gate. Same root shell:

```bash
G=ggpin D=/opt/ggpin E=/etc/ggpin/compose.env
date -u +%Y-%m-%dT%H:%M:%SZ | install -m 0600 -o root -g root /dev/stdin "$(dirname "$E")/restore-quarantine"
L9=/var/lib/$G/releases/lock   # deploy.sh's lock; missing on a host where no deploy ran yet
if [ ! -d "${L9%/*}" ]; then echo "STOP: ${L9%/*} missing: install -d -m 0700 ${L9%/*}, then start again"
elif ! { exec 9>"$L9" && flock -n 9; }; then echo "STOP: a deploy or rollback of $G is running"; fi
C="docker compose -p $G --env-file $E"
BACKUP_IMAGE=$(awk 'index($0, "BACKUP_IMAGE=") == 1 { v = substr($0, 14) } END { print v }' "$E")
TS=$(date -u +%Y%m%dT%H%M%SZ)
(
  set -eo pipefail; umask 077   # the /root files below name orders and tables: root only
  flock -n 9   # the release lock taken above (deploy.sh/rollback.sh take the same)
  run() { docker run --rm --pull never --network none "$@"; }
  DV=${G}_dump_$TS
  for v in "${G}_pgdata_before_restore_$TS" "${G}_wal_archive_before_restore_$TS" "$DV"; do
    if docker volume inspect "$v" >/dev/null 2>&1; then echo "STOP: $v exists"; exit 1; fi
  done
  $C stop proxy api web admin worker bankfeed backup postgres
  w=$($C ps --status running --status restarting -q worker bankfeed)
  [ -z "$w" ]
  for p in pgdata wal_archive; do
    docker volume create "${G}_${p}_before_restore_$TS" >/dev/null
    run --user 0:0 -v "${G}_$p:/a:ro" -v "${G}_${p}_before_restore_$TS:/b" --entrypoint sh "$BACKUP_IMAGE" -c 'cp -a /a/. /b/'
    run --user 0:0 -v "${G}_$p:/a:ro" -v "${G}_${p}_before_restore_$TS:/b:ro" --entrypoint sh "$BACKUP_IMAGE" /opt/backup/bin/pitr-check.sh same /a /b
    run --user 0:0 -v "${G}_$p:/d" --entrypoint find "$BACKUP_IMAGE" /d -mindepth 1 -delete
  done
  run --user 0:0 -v "${G}_backup_state:/s" --entrypoint rm "$BACKUP_IMAGE" -f /s/wal.last_shipped /s/base.start_wal /s/base.prev_start_wal
  docker volume create "$DV" >/dev/null
  run --user 0:0 -v "$DV:/v" --entrypoint chown "$BACKUP_IMAGE" 70:70 /v
  $C run --rm --no-deps -v "$DV:/restore" backup-restore /opt/backup/bin/restore-fetch.sh dump /restore latest
  $C up -d --wait postgres                     # the image's initdb on the empty pgdata
  $C exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U ggpin -d ggpin <"$D/postgres/roles.sql"
  run -v "$DV:/r:ro" --entrypoint sh "$BACKUP_IMAGE" -c 'cat "$(find /r -name "ggpin-*.dump" | sort | tail -n 1)"' |
    $C exec -T postgres pg_restore --exit-on-error -U ggpin -d ggpin
  run -v "$DV:/r:ro" --entrypoint sh "$BACKUP_IMAGE" -c 'cat "$(find /r -name manifest.tsv | sort | tail -n 1)"' >"/root/manifest-dump-$TS.tsv"
  run -v "$DV:/r:ro" --entrypoint sh "$BACKUP_IMAGE" -c 'basename "$(find /r -name "ggpin-*.dump" | sort | tail -n 1)"' >"/root/dump-name-$TS"
  $C exec -T postgres psql -X -q -At -F "$(printf '\t')" -U ggpin -d ggpin <"$D/backup/sql/manifest.sql" >"/root/manifest-restored-$TS.tsv"
  diff "/root/manifest-dump-$TS.tsv" "/root/manifest-restored-$TS.tsv"
  docker volume rm "$DV" >/dev/null
)
if [ $? = 0 ]; then echo 'restored, manifest identical: now \password for every role, then the base backup'
  # The restore point: the dump's snapshot time (its name, stamped just before the snapshot; security
  # audit L-d), or the newest restored order + 1 s if that is later ("createdAt" is UTC).
  DS=$(sed -n 's/^ggpin-\([0-9]\{8\}T[0-9]\{6\}\)Z\.dump$/\1/p' "/root/dump-name-$TS")
  RP=$([ -z "$DS" ] || $C exec -T postgres psql -X -At -U ggpin -d ggpin -c "SELECT to_char(greatest(to_timestamp('$DS', 'YYYYMMDD\"T\"HH24MISS')::timestamp, max(\"createdAt\") + interval '1 second'), 'YYYY-MM-DD\"T\"HH24:MI:SS\"+00:00\"') FROM \"Order\"")
  [ -n "$RP" ] || echo 'STOP: no restore point (dump name?)'
else RP=''; echo 'STOP: see above; the old data and archive are in the *_before_restore_<TS> volumes'; fi
```

Then `\password` for every role (`ggpin_backup` from its pgpass file as in RESTORE.md), and
`$C up -d backup && $C exec -T backup /opt/backup/bin/pg-basebackup.sh` must succeed (the first base
of the new cluster), then "Before `up`".

## Before `up`

After every restore (PITR block 2 done, or the dump restore and its base backup), in the same
root shell: [RESTORE-GATE.md](RESTORE-GATE.md) block 1 (stop and list), [RESTORE-RECONCILE.md](RESTORE-RECONCILE.md)
block 1b (the old data), RESTORE-GATE.md block 2 (order quarantine), RESTORE-RECONCILE.md blocks 3a,
3b and its steps (what the restore forgot), then RESTORE-GATE.md block 4. Worker, bankfeed and proxy
stay down until that last block.

## Redis

Redis is secondary. To restore it: stop redis, `restore-fetch.sh redis` (in `backup-restore`), copy
`dump.rdb` and `appendonlydir/` into the `redisdata` volume (owner 999:999, mode 0640, dirs 0750),
start redis. The `redisdata` volume root must stay owned by 999 (redis's uid): redis starts with
`chgrp 999 /data && chmod -R g+rX,o-rwx /data` and exits if that fails, so a wrong owner means a
restart loop (api and worker lose Redis): `docker run --rm --network none --user 0:0 -v
${G}_redisdata:/d <redis image> chown -R 999:999 /d`, then `$C up -d redis`. After a Postgres restore "Before `up`" empties the `fulfill-order` queue whatever Redis
holds: `jobId = orderId` does not stop a second payment once the database forgot the first one.

## Measured (local, fake data, local restic repository, no network)

Compose rehearsal fix round 8 (2026-12-06): the real compose files, 300 users, 4000 ledger entries,
dump 629 KB, the api image of main (ops CLI of PR #20); the blocks of this file, RESTORE-GATE.md and
RESTORE-RECONCILE.md run unchanged (only `G`, `D`, `E`, `/root/` and the release lock path
swapped). The first VPS drill against B2 replaces these numbers.

- Restore drill `--fetch latest` (`backup-restore`, next to the running `backup`): RTO 20 s.
- PITR block 1: marker first; RPO 0 s (35 of 35 markers written 2 s apart up to the runbook start),
  promoted after 19 s, RTO 20 s (final WAL ship included), restore point printed; an uncompressed
  segment replayed via `cp`. A hole in the shipped archive: `pitr-prepare: STOP: WAL hole after …`,
  postgres never started.
- Block 2: guard ok, both copies checked, `00000002.history.gz` in restic, base ok, timeline 2 archives.
- Dump restore: data and archive aside, manifest identical, restore point not before the dump's
  stamp, the new cluster archived into the empty archive (4 files, 0 failures), base ok.
- After the dump restore, with the CLI: block 1 put 3 PAID orders in quarantine; block 1b (compose.env
  without `POSTGRES_IMAGE`: the running postgres's image) read 6500+ old orders and listed each
  quarantined order's old transfers; block 2 quarantined them with the owner code, delivered one with
  `--ton-tx`, one with `--fragment-ref`, refunded one (MANUAL, `--restore-checked`).
- 3a: 6508 outgoing, 2 known, 6506 unknown; 3b (ids on psql's stdin): the `--fragment-ref` order
  `restored`, a lost order `adjust`, a bounce and its retry ONE order `adjust`, a refunded order and
  6500 others `netted`, one `unattributable`. `wallet:adjust --key restore_<TS>_<orderId>`: 2 entries
  although run 3 times (one first on the wrong user: block 4 refused it).
- Block 4 refused: wrong user, an order still in the database marked adjusted, a missing lost line,
  netted ↔ adjusted against 3b's step (both ways), a wrong order for a transaction, a ledger entry not
  in the file, an old DELIVERED order REFUNDED now, a block-2 evidence hash of another order, a
  transaction added after 3b, a list written before stop + 10 min, open orders, no owner file. With
  the complete file (6506 lost lines), and without old data (`adjusted-manual`): checks pass,
  preflight fails (test host), marker back.
- After the preflight (stub preflight, starts faked, `manual-reconcile` line): a failure after `up`
  (the stop failing too) wrote the marker first; the bank wait needed 3 heartbeats when new messages
  kept coming (PAGE_CAP), then everything started, the marker went, the customer files were removed.
- Without the final WAL ship (fix round 1) the last 70 s were lost: archive_timeout (60 s) + one
  ship interval (60 s) is the RPO of a lost server. gzip: a quiet 16 MB segment is 16-24 KB.
