# ggpin backups and restore (P11-S9)

D-73 (8): WAL archive (PITR) + nightly logical dump, encrypted, off-site; RPO <= 5 min, RTO <= 2 h;
14 daily + 12 monthly; a restore drill is mandatory (monthly and before launch). D-77 amendment
(2026-11-30): `ggpin_backup` is `LOGIN REPLICATION BYPASSRLS`, connection limit 3, admitted by
`pg_hba.conf` only from the backup container's address. Off-site store, the B2 key and recovery
from a deleted or exposed repository: [B2.md](B2.md).

## What runs

| What                                                                           | When                                                             | Where it goes                                                                        |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| WAL segments (`archive_command` -> `/wal-archive`, busybox `gzip`+`fsync`)     | every finished segment, at least every 60 s (`archive_timeout`)  | `wal_archive` volume                                                                 |
| `wal-ship.sh` (own background cycle, beside the daily jobs)                    | every minute                                                     | restic tag `wal`                                                                     |
| `pg-basebackup.sh` (tar, `-X stream`, SHA-256 manifest)                        | daily `BACKUP_DAILY_AT` (default 21:30 UTC = 02:30 Tashkent)     | tag `base`                                                                           |
| `pg-dump.sh` (`-Fc` + `manifest.tsv` in the same snapshot + `SHA256SUMS`)      | daily, after the base                                            | tag `dump`                                                                           |
| `pre-deploy.sh` (host, root) -> `pg-dump.sh` in the running `backup` container | every deploy, step 5 of `deploy/deploy.sh`, before the migration | tags `dump`, `pre-deploy`, cleaned reason; 30 days                                   |
| `redis-copy.sh` (`dump.rdb` + `appendonlydir`)                                 | daily                                                            | tag `redis`                                                                          |
| `restic forget` + `prune` + `check --read-data-subset=5%`                      | Sundays                                                          | dump/redis 14 daily + 12 monthly (+ every pre-deploy dump 30 days); base/wal 15 days |
| Healthchecks.io `backup` ping (`/fail` if any daily job failed)                | daily                                                            | dead-man                                                                             |

A failed pre-deploy dump (backup container down, dump or upload error) stops the deploy before
anything changes; staging without a backup service only WARNs. The log names the restic snapshot
id of the dump (`restore-fetch.sh dump <dir> <id>` restores exactly it). The base backup and the
dumps share one lock (`db_job_lock`, at most 30 min of waiting), so a deploy during the nightly
base waits for it, and a pre-deploy upload waits up to 10 min for the Sunday prune
(`--retry-lock`).

restic encrypts and authenticates everything (AES-256 + Poly1305) before it leaves the host. The
monitor (deploy/monitor) alerts on `<kind>.err.json` and on age: dump/base/redis > 26 h, wal and
archiver > 15 min, repo > 8 days. A repository that does not open when the backup container
starts (wrong password, `config`/`keys` deleted or hidden) writes `repo.err.json` and pings the
dead-man `/fail`, then retries every 5 min.

## Wiring (once)

Everything under `/etc/ggpin` is root-only: directories 0700, `compose.env` 0600 root, secret files
0400 owned by the container uid that reads them (the deploy preflight fails otherwise). Run the
compose commands as root (`C` below):

```bash
sudo install -d -m 0700 -o root -g root /etc/ggpin /etc/ggpin/secrets
sudo install -m 0600 -o root -g root /dev/null /etc/ggpin/compose.env   # then: sudoedit it
C="sudo docker compose -p ggpin --env-file /etc/ggpin/compose.env"
```

`/etc/ggpin/compose.env` (non-secret values; staging: the same under `/etc/ggpin-staging`, and the
secret paths have no default any more, so a staging stack can never mount production secrets):

```
GGPIN_ENV_DIR=/etc/ggpin
GGPIN_SECRETS_DIR=/etc/ggpin/secrets
COMPOSE_FILE=/opt/ggpin/compose.prod.yml:/opt/ggpin/backup/compose.backup.yml:/opt/ggpin/monitor/compose.monitor.yml
BACKUP_IMAGE=<registry>/ggpin-backup@sha256:<digest>
BACKUP_RESTIC_REPOSITORY=s3:https://s3.<region>.backblazeb2.com/<bucket>/ggpin
```

With `COMPOSE_FILE` set, every `docker compose -p ggpin --env-file /etc/ggpin/compose.env ...`
command includes the backup and monitor files (the `-f compose.prod.yml` in `deploy/COMPOSE.md` must
then be dropped, or all three `-f` given).

**Production never runs without `backup/compose.backup.yml`.** WAL archiving is switched on in
that file (the `-c archive_*` settings of its `postgres` command), not in `postgresql.conf`; a
production stack without it would not archive at all, and `pre-deploy.sh` stops every production
deploy without a `backup` service. Staging runs `compose.prod.yml` alone: no archiving (so no
failing `archive_command` can fill `pg_wal` on the disk production shares), no backups, no
monitor (`deploy/monitor/MONITOR.md`).

## Off-site store and secrets

1. Bucket, lifecycle and the VPS key (no `deleteFiles`): [B2.md](B2.md) section 1.
2. On the VPS, files 0400 owned by uid/gid 70 in `/etc/ggpin/secrets/` (never in git, never in a
   chat). Values are typed at a silent prompt (`read -rs`) and piped by shell builtins into
   `install`: never on a command line (argv, `ps`), in shell history or on the screen.
   ```bash
   # put_secret <file> <uid>: silent prompt, 0400 <uid>:<uid>; also used by deploy/monitor/MONITOR.md.
   # Pasting a value: the clipboard rule of deploy/vps/SECRETS.md section 0, item 6.
   put_secret() { IFS= read -rs -p "$1: " v; echo; printf '%s\n' "$v" |
     sudo install -m 0400 -o "$2" -g "$2" /dev/stdin "/etc/ggpin/secrets/$1"; unset v; }
   put_secret deadman_backup_url 70        # Healthchecks.io ping URL of the `backup` check
   IFS= read -rs -p 'B2 keyID: ' kid; echo; IFS= read -rs -p 'B2 applicationKey: ' key; echo
   printf '[default]\naws_access_key_id = %s\naws_secret_access_key = %s\n' "$kid" "$key" |
     sudo install -m 0400 -o 70 -g 70 /dev/stdin /etc/ggpin/secrets/backup_s3_credentials; unset kid key
   openssl rand -base64 48 | sudo install -m 0400 -o 70 -g 70 /dev/stdin /etc/ggpin/secrets/restic_password
   # ggpin_backup password: generated (openssl rand -hex 32), never typed or invented, never shown.
   openssl rand -hex 32 | sudo sh -c 'IFS= read -r p; printf "postgres:5432:*:ggpin_backup:%s\n" "$p" |
     install -m 0400 -o 70 -g 70 /dev/stdin /etc/ggpin/secrets/backup_pgpass'
   sudo ls -l /etc/ggpin/secrets/                # -r-------- 70 70 for the four backup files
   ```
   Once postgres runs (first `$C up -d postgres`), give the role that password from the file:
   `exec -T` has no tty, so psql's `\password` reads both prompts from stdin and sends only a SCRAM
   verifier (the plain password is never in a statement or a server log; verified with
   `log_statement=all`):
   ```bash
   sudo sh -c 'p=$(cut -d: -f5 /etc/ggpin/secrets/backup_pgpass); printf "%s\n%s\n" "$p" "$p"' |
     $C exec -T postgres psql -U ggpin -d ggpin -c '\password ggpin_backup'
   ```
   - `restic_password`: **losing it = losing every backup.** Copied once to paper, kept by both
     partners (like the wallet phrase, D-71); it is not in B2. The one exception to "never on the
     screen", and only for that copy: alone at the console, terminal logging/recording off (no
     `script`, tmux logging or SSH client session log), `sudo less /etc/ggpin/secrets/restic_password`,
     write it down, quit, then `clear`.
3. **Before the first real backup:** the one-time key check of [B2.md](B2.md) section 2. If any
   step fails, stop there (no `restic init`, no backup) and report it.
4. `restic init` once: `$C run --rm --no-deps backup-restore restic init`. Right after it, the
   offline copy of `config` and `keys/` ([B2.md](B2.md) section 3).
5. First backups right away (do not wait for the night): `$C up -d backup`, then
   `$C exec backup /opt/backup/bin/pg-basebackup.sh && $C exec backup /opt/backup/bin/pg-dump.sh`.

One-off restic commands (`restic snapshots`, `check`, restores, the drill's fetch) run in the
`backup-restore` service (profile `restore`: egress only, no fixed address, no database password),
never as `$C run backup`: a second container on the backup's fixed address fails with "Address
already in use" while the loop runs.

## Dead-man: Healthchecks.io (owner decision 2026-11-30)

Two checks, Telegram integration to both partners: `host` (period 5 min, grace 10 min; pinged by the
monitor) and `backup` (period 24 h, grace 2 h; pinged by the backup loop). The ping URLs are secrets:
files `deadman_host_url` (uid 10006) and `deadman_backup_url` (uid 70), never logged.

## Restore drill (monthly, before launch, after every restore-path change)

```bash
sudo -i     # root shell: compose.env and the secrets are root-only (0700 /etc/ggpin)
MIGRATE_IMAGE=<deployed migrate digest> API_IMAGE=<deployed api digest> \
  DRILL_LOG_DIR=/var/log/ggpin-drill /opt/ggpin/backup/restore-drill.sh --fetch latest --project ggpin
```

It fetches the newest dump through `backup-restore` (the compose command of `release-lib.sh`
`setup_paths`), restores it into a throw-away Postgres on an internal network, checks
`SHA256SUMS`, compares the manifest (row counts of every table, ledger and coin sums per kind, every
user's balance digest, migrations) byte for byte, runs `prisma migrate status`, and boots the API on
it as production (internal network; its webhook URL is on `.invalid`), `FULFILLMENT_DRY_RUN=true`,
`BANK_FEED_MODE=off` and random one-time values only. No worker runs and no wallet key exists in
the drill, so no TON can leave. The log (0600 in a 0700 directory) ends with `RESULT ok ... RTO`.
Keep the log.

## Disaster restore (production)

PITR, logical dump, Redis, the mandatory "Before `up`" step after every restore (worker and bank
feed stay stopped, open orders listed, the `fulfill-order` queue emptied) and the measured RPO/RTO:
[DISASTER.md](DISASTER.md).
