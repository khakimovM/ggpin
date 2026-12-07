# ggpin host monitor (P11-S8 [A])

D-73 (9): host alerts through a separate **ops** bot whose token lives only in the `monitor`
container; the main bot token stays in `api.env`. An external dead-man (Healthchecks.io) warns when
the whole VPS is gone. Application alerts (`workerDown` from `worker-down.watchdog.ts`, `queueStuck`,
`bankfeedDown`, fulfillment, bank-feed) stay in the apps and are not duplicated here.

## Checks (every 60 s)

| Check                       | Alert                                                                            | Source                                        |
| --------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------- |
| Disk of the root filesystem | >= 80 % warn, >= 90 % crit                                                       | `statfs` of `/host-state` (a host dir on `/`) |
| RAM                         | MemAvailable < 10 % warn, < 5 % crit                                             | `/proc/meminfo` (host numbers)                |
| Containers                  | missing, not running, unhealthy, OOM-killed, >= 3 restarts in 15 min             | `containers.tsv` from the host timer          |
| Postgres / Redis alive      | as containers (their compose healthchecks)                                       | same                                          |
| Redis memory                | >= 80 % of `maxmemory` (256 MB; >= 95 % crit)                                    | `docker stats` in `containers.tsv`            |
| TLS                         | < 14 days left (< 3 crit), handshake failing twice                               | `tls.connect` to each public name, every 6 h  |
| Backups                     | dump/base/redis > 26 h, wal/archiver > 15 min, repo > 8 d, any `<kind>.err.json` | `backup_state` volume (read-only)             |
| Host state file             | older than 180 s                                                                 | the timer stopped                             |

An alert is sent when a problem appears, repeated every 6 h while it lasts, and a `[TIKLANDI]`
message follows when it is gone (state in the `monitor_state` volume survives restarts). Every
recipient in `OPS_CHAT_IDS` gets every message (D-53 (7)); one failing chat does not block the
others. Texts: `messages.uz.json` (owner-facing, Uzbek only like the admin panel).

`wal` stays fresh on an idle server too: with no new segment, `wal-ship.sh` marks it `up-to-date`
when the archiver is not failing and its last archived file is the newest one shipped. A permanent
replication slot (security audit M-1) shows up as an `archiver` error with the detail
`permanent-replication-slot`; `repo` is the Sunday forget/prune/check and a repository that does
not open when the backup container starts (deleted or hidden keys, wrong password).

**Staging has no monitor and no backups** (alerts and backups are for production only). The
staging `COMPOSE_FILE` (`/etc/ggpin-staging/compose.env`) is `compose.prod.yml` alone: never add
`monitor/compose.monitor.yml` (it would need its own state, label and ops chat) or
`backup/compose.backup.yml` (staging would then archive WAL; `deploy/backup/RESTORE.md`). The host
timer writes `containers.tsv` for the project `ggpin` only (`ggpin-hoststate.sh` with its
defaults), so staging containers and staging TLS names are not watched; the root disk check of the
production monitor still covers the disk both share.

No container gets the Docker socket: the host timer runs `docker ps`/`inspect`/`stats` as root and
writes only service, status, health, restart count, OOM flag, exit code and memory (never the full
inspect, which holds every container's environment).

## Owner setup

1. **Ops bot:** @BotFather -> `/newbot` (a name distinct from the main bot), take the token. Each
   partner opens the bot and presses Start (a bot cannot message a user first). Chat ids: each partner
   sends any message, then on the VPS (after step 2; the token goes to curl as a config on stdin,
   never on its command line):
   ```bash
   sudo sh -c 'printf "url = \"https://api.telegram.org/bot%s/getUpdates\"\n" "$(cat /etc/ggpin/secrets/ops_bot_token)"' |
     curl -s -K - | grep -o '"chat":{"id":[0-9-]*'
   ```
2. Secrets, files 0400 owned by uid/gid 10006 in `/etc/ggpin/secrets/` (directory 0700 root,
   `deploy/backup/RESTORE.md` "Wiring"): `ops_bot_token` and `deadman_host_url` (Healthchecks.io
   `host` check: period 5 min, grace 10 min, Telegram integration to both partners). Typed at a
   silent prompt, never on a command line, in history or on the screen (`put_secret` as in RESTORE.md):
   ```bash
   put_secret() { IFS= read -rs -p "$1: " v; echo; printf '%s\n' "$v" |
     sudo install -m 0400 -o "$2" -g "$2" /dev/stdin "/etc/ggpin/secrets/$1"; unset v; }
   put_secret ops_bot_token 10006
   put_secret deadman_host_url 10006
   sudo ls -l /etc/ggpin/secrets/        # -r-------- 10006 10006 for both
   ```
3. `/etc/ggpin/compose.env` (0600 root, `sudoedit`): `OPS_CHAT_IDS=<id1>,<id2>`; `COMPOSE_FILE` as
   in `deploy/backup/RESTORE.md` "Wiring", where `C` (root compose command) is defined.
4. Host timer:
   ```bash
   sudo install -d -m 0755 /var/lib/ggpin-monitor/state
   sudo chmod 0755 /opt/ggpin/monitor/host/ggpin-hoststate.sh
   sudo cp /opt/ggpin/monitor/host/ggpin-hoststate.{service,timer} /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now ggpin-hoststate.timer
   sudo cat /var/lib/ggpin-monitor/state/containers.tsv     # one line per container
   ```
5. Start and prove delivery to **every** recipient:
   ```bash
   $C up -d monitor
   $C run --rm monitor node /opt/monitor/monitor.mjs --test   # "2/2 delivered", exit 0
   $C run --rm monitor node /opt/monitor/monitor.mjs --once   # current problems, sends nothing
   ```
   Then provoke one alert on staging (e.g. `MONITOR_EXPECTED_SERVICES` with a name that does not
   exist, or `DISK_WARN_PCT=1`) and confirm both partners got it and the `[TIKLANDI]` after.
   Dead-man: stop the monitor 15 min on staging -> Healthchecks.io must alert both partners.

Not verified locally: systemd units, the real Telegram API, Healthchecks.io, the public TLS names
(local tests used a fake Telegram endpoint and fixture state files).
