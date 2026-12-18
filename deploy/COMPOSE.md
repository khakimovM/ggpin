# deploy/compose.prod.yml — design notes (P11-S2, S3)

The compose file keeps short comments and points here for the reasoning (kept under 300 lines, review K6). Owner runbook (commands, secret
files, uids): `deploy/vps/README-2.md` step 12.

## Commands

```bash
C="sudo docker compose -p ggpin --env-file /etc/ggpin/compose.env"   # files: COMPOSE_FILE in compose.env
$C config -q
$C pull                                    # then preflight.sh (Roles: deploy order)
$C --profile migrate run --rm migrate      # explicit deploy step BEFORE `up` (docs/05 runbook 13)
$C up -d  # stop if /etc/<project>/restore-quarantine exists
```

- Migrations never run implicitly; no service depends on `migrate`. Never `migrate reset` on this stack.
- Images come from the private registry pinned by digest (D-73 (5)). The VPS holds no source and no
  compiler, so there is no `build:`. `/etc/ggpin/compose.env` holds only non-secret interpolation values
  (images, subnets, bind address): `deploy/env/compose.env.example`. `preflight.sh` fails when an
  `*_IMAGE` there is not pinned by `@sha256:`.
- One compose project per environment on the VPS (`-p ggpin`, `-p ggpin-staging`), each with its own
  edge subnet.

## Networks

| Network        | Kind                       | Members                                                                             |
| -------------- | -------------------------- | ----------------------------------------------------------------------------------- |
| `ingress`      | bridge, the only published | proxy (also its ACME egress)                                                        |
| `edge`         | internal                   | proxy, api, web, admin                                                              |
| `data-api`     | internal                   | api, postgres, redis                                                                |
| `data-workers` | internal                   | worker, bankfeed, migrate (backup), postgres, redis                                 |
| `egress`       | bridge, no ports, ICC off  | api (Bot API), worker (TON, Fragment, suppliers, price sources), bankfeed (MTProto) |

- `data` is split in two (review N2 / SA N-5): the worker cannot reach `api:5000`, and the api cannot
  reach the worker side. Both still reach postgres and redis.
- `egress` has `enable_icc=false`: a container on it cannot reach another one THROUGH it, so it adds no
  path between services. postgres, redis, web, admin and migrate are not on it.
- Only the proxy publishes ports (Docker-published ports bypass ufw: `deploy/vps/README.md` step 6):
  80/tcp and 443/tcp on IPv4, and a plain `up -d` starts it (no profile since P11-S3). Its rules (TLS,
  log redaction, closed readiness, Telegram-only webhook, admin path allowlist, no XFF trust), the
  non-root setup and the HTTP/3 decision: `deploy/proxy/README.md`.
- web's server-side calls go to `api:5000` over edge, not through the proxy, so the API sees the web
  container's address for all of them (one rate-limit bucket, SA N-7). Not solved here: p11-plan.

## Proxy (P11-S3)

- Caddy from `deploy/proxy/` (Caddyfile, Dockerfile, README.md). The only public service: a plain `up -d`
  publishes 80/443 (tcp; HTTP/3 off, `deploy/proxy/README.md` §3).
- uid 65532 with NO capability: low ports come from the namespaced sysctl
  `net.ipv4.ip_unprivileged_port_start=0`, and the image strips the upstream binary's file capability.
- `depends_on`: api and web must be healthy before the proxy starts. admin is `service_started` +
  `required: false` (review K4): a crashed or unhealthy admin container must not keep the store and the
  API offline; the admin name then answers 502 (S3 test 3) and the other names keep working.
- The admin SPA and the admin API share one origin (`https://<ADMIN_DOMAIN>`, `/api/v1/admin/*` proxied
  to `api:5000`); the admin name is public (D-98) but serves only the SPA, the admin API and the
  liveness probe (other `/api` paths 404); the public API name refuses
  every `admin` path (S3-1). Hence `ADMIN_API_ORIGIN` = the admin name (`deploy/env/compose.env.example`).

## Roles: worker and bankfeed (D-76)

One worker image (`WORKER_IMAGE`), two containers. `WORKER_ROLE` is set in each service's `environment:`
(an `env_file` cannot override it); production refuses a missing role and `all` (dev/test only).

| Service    | `WORKER_ROLE` | uid   | Runs                                                                                                       | Secrets                                                                                                                                                   |
| ---------- | ------------- | ----- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `worker`   | `fulfillment` | 10003 | value out: TON hot wallet, Fragment, fulfill-order, recipients, price/FX sync, order reconcile             | `wallet_enc_key`, `fragment_session_enc_key`, `ton_witness_api_key`, `buypin_api_key` (optional), `voucher_enc_key`, `voucher_hash_key` (optional, D-115) |
| `bankfeed` | `bankfeed`    | 10004 | value in: bank-feed listener + re-scan, P2P matcher (TOPUP), card limits, top-up expiry, payment reconcile | `bank_feed_enc_key`                                                                                                                                       |

- Each role builds only its own Nest modules (`apps/worker/src/worker-role-modules.ts`) and its env loader
  refuses the other side's secrets: the fulfillment process never loads `@mtcute/*` or better-sqlite3, the
  bankfeed process never builds a TON wallet (`FULFILLMENT_DRY_RUN` there: only `true` or unset).
- No published port, no HTTP surface. Health = the role's own Redis heartbeat (image HEALTHCHECK, the
  same rule as the boot): `worker:heartbeat` for fulfillment, `bankfeed:process-heartbeat` for bankfeed.
- `worker` has `BANK_FEED_MODE: off` in compose. `bankfeed` has no profile and the same restart policy
  as worker: a plain `up -d` starts it. Until the Telegram session exists, `BANK_FEED_MODE=off` in
  bankfeed.env keeps the listener off (D-76 (5)); the matcher, expiry and reconcile still run.
- The image carries `LABEL uz.ggpin.worker-roles="fulfillment,bankfeed"`. `preflight.sh`
  (`preflight-compose.sh` on the rendered config, `preflight-roles.sh` on the image) fails on a compose without both roles, a bankfeed with `profiles:`/`command:`/
  `restart: "no"` (the pre-D-76 file), a `WORKER_IMAGE` without the label (the pre-D-76 image would
  ignore `WORKER_ROLE` and run every module), and on any container whose `/run/secrets` names differ
  from the table (names only, never contents).

### Deploy order (both roles)

1. `$C config -q`, then `$C pull` (the images must be on the host before preflight looks at them).
2. `sudo bash deploy/vps/preflight.sh` (one `--compose` per `-f` of `$C`, and `--project` if not `ggpin`): the
   rendered compose of every profile (`docker compose --profile '*' config --format json`, read by
   `preflight-facts.py` with `python3 -I`): an allowlist of service keys, mounts, networks, top-level
   volumes/networks, and the repo's own command/entrypoint/healthcheck (a change to the three compose
   files must update the tables in `preflight-facts.py` in the same commit, or preflight FAILs); each
   image = its `*_IMAGE` in compose.env, no `COMPOSE_*`/`DOCKER_*` line but `COMPOSE_FILE` there;
   `preflight-envfacts.py`: without env files the project must equal the render of the repo's own
   files (every value, tmpfs, ulimits, secret modes, ipam), and every environment name must be set by
   the repo's compose or listed in `deploy/env/<service>.env.example` (a new variable: add it to the
   example in the same commit); `NODE_*` (not `NODE_ENV`), `LD_*`, `*_PROXY`, `SSL_CERT_*`, ... never;
   images by digest, users, roles, secret lists and sources, env files, env names; the `WORKER_IMAGE` label (an image
   that is not on the host is a FAIL; `--before-pull` turns it into a WARN, only on a fresh host before
   its first pull, and refused once a ggpin container or a `ggpin_pgdata` volume exists), uids, secret files.
   Preflight is not a security boundary: it catches operator mistakes, and anyone with access to Docker is
   effectively root on the host. From `/etc/ggpin` only the six secret files are mounted; any other mount
   of it (the directory, an env file, a parent such as `/etc` or `/`, a symlink to it) is a FAIL in preflight.
3. `$C --profile migrate run --rm migrate` (the new code may need the new schema), then `$C up -d`: (stop if `/etc/<project>/restore-quarantine` exists)
   worker and bankfeed are recreated from the same `WORKER_IMAGE`.
4. `$C logs worker bankfeed | grep "worker started"`: `role=fulfillment` and `role=bankfeed`, each with
   only its own consumers; both `healthy` in `$C ps`; then `preflight.sh --expect-running` (all eight
   services must be running; uids, secret names, roles of the running containers).
5. Bank feed live (after docs/05 runbook 1/1a): `BANK_FEED_MODE=live` in bankfeed.env, `$C up -d bankfeed`. (stop if `/etc/<project>/restore-quarantine` exists)

## Container uids (SA H-1)

One worker image, two uids: `worker` 10003 (image default), `bankfeed` 10004 (compose `user:`); the
`migrate` target runs as 10005 (image `USER` + compose `user:`; it holds the DDL owner's URL). All three
have a passwd entry in the image (no home, nologin) and own no file in it; the image build fails if any
file under `/app` is owned by or writable for 10003 or 10004. With `read_only: true` the only writable place
is the `/tmp` tmpfs (mode 1777), and neither role writes to disk: the MTProto client keeps its session
in memory (`MemoryStorage`, `apps/worker/src/bank-feed/client/mtcute-loader.ts`; better-sqlite3 only opens
`:memory:`), the session blob and keys come from env/secret files, and the Fragment recorder (the only
code that writes files) is removed from the image. `preflight.sh` checks every service's `user:` in the
rendered compose config, the real uid of each running ggpin container (`/proc/<pid>/status`) and the owner of each
secret file.

## Migrate

One-shot `prisma migrate deploy` (`apps/worker/Dockerfile` target `migrate`), the explicit deploy step
`--profile migrate run --rm migrate`. `data-workers` network only; its `DATABASE_URL` is the migration
(DDL owner) role, separate from the runtime role (P11-S6).

## Hardening (`x-hardened`, every service)

read_only rootfs + `/tmp` tmpfs, `cap_drop: ALL`, `no-new-privileges`, core dumps off (`ulimit core 0`:
the worker/bankfeed hold an open MTProto session and key material in memory, docs/05 runbook 7),
pids/memory limits, `restart: unless-stopped`, local log driver with rotation. No service adds a
capability back: the proxy binds 80/443 as uid 65532 through `net.ipv4.ip_unprivileged_port_start=0`
(a per-container network-namespace sysctl).

## Memory budget (KVM 2: 2 vCPU / 8 GB)

postgres 1536m | redis 512m | api 768m | worker 768m | bankfeed 512m | web 768m | admin 64m | proxy 256m
= 5184m steady. Transient: migrate 512m. Reserved: backup 512m (S9), umami 512m (S15) => 6.2 GB with
everything; ~1.8 GB stays for the host (kernel, dockerd, sshd, page cache). Redis `maxmemory 256mb`
inside its 512m limit leaves room for the AOF-rewrite/BGSAVE fork (copy-on-write).

## Secrets

- Docker `secrets:` with a `file:` source only, never `environment:`. Compose IGNORES `mode`/`uid` for
  file secrets (docs/05 runbook 7): the container sees the host file's own mode and owner, so each file is
  installed 0400 and owned by the uid of the ONE container that reads it:

  | File                       | Reader         | Owner |
  | -------------------------- | -------------- | ----- |
  | `postgres_password`        | postgres image | 70    |
  | `redis_users.acl`          | redis image    | 999   |
  | `wallet_enc_key`           | worker         | 10003 |
  | `fragment_session_enc_key` | worker         | 10003 |
  | `ton_witness_api_key`      | worker         | 10003 |
  | `buypin_api_key`           | worker         | 10003 |
  | `voucher_enc_key`          | worker         | 10003 |
  | `voucher_hash_key`         | worker         | 10003 |
  | `voucher_enc_key_api`      | api            | 10001 |
  | `bank_feed_enc_key`        | bankfeed       | 10004 |

- `buypin_api_key` (D-108) is optional: compose mounts `/dev/null` until `compose.env` sets
  `BUYPIN_API_KEY_SOURCE`, so the store starts without the key while `BUYPIN_MODE=off`
  (`deploy/vps/SECRETS-BUYPIN.md`). A path without its file stops the worker, like every other secret.
- The gift-card keys (D-115, `deploy/vps/SECRETS-VOUCHER.md`) are optional too, all three or none:
  `VOUCHER_ENC_KEY_SOURCE`, `VOUCHER_HASH_KEY_SOURCE` and `VOUCHER_ENC_KEY_API_SOURCE`. The last one is a
  copy of `voucher_enc_key` for the api (a secret file has one reader); preflight compares the two.

- Create (root, `deploy/vps/SECRETS.md` command 1, `mk`): a key file is written ONLY when it is missing (an existing,
  empty or symlinked file is never overwritten); a deliberate replacement is `SECRETS.md` 4.0 only, the tonapi key
  `deploy/vps/SECRETS-TONAPI.md` 3 (staged, proved by `ton:witness-check`, then moved in). An existing file: `chown 10003:10003` / `chown 10004:10004`
  and `chmod 0400`. `preflight.sh` fails on any other owner or mode.
- The worker image runs as 10003 and bankfeed as 10004 (H-1, "Container uids" above), so the real keys
  may go onto the VPS (S5). Host login accounts use uids 2001+ (README step 3), never 10001–10006.
- Values the code reads only from the environment (JWT/OTP/pay-token peppers, the bot token,
  DATABASE_URL/REDIS_URL with their passwords, TON_MNEMONIC_ENC, BANK_FEED_SESSION_ENC, ...) live in
  per-service env files outside the repo: `/etc/ggpin/<service>.env`, 0600 root (`env_file`).
- Worker-only values exist only in worker.env / bankfeed.env and their secrets; api, web and admin never
  get them (the API also refuses to boot if one appears, `packages/shared` env-secrets.ts).
- Runtime services must not use the postgres superuser (`POSTGRES_USER`): P11-S6 creates separate
  runtime roles BEFORE the first `up`; `preflight.sh` fails when api.env/worker.env use the superuser.

## Redis users (P11-S6)

The ACL file is `deploy/env/redis-users.acl.example`: one line per user, placeholders only. Redis 7.4
allows no comments in an ACL file, so the reasons live here. Install: only by `deploy/vps/README-3.md`
step 3 (passwords made straight into files with `openssl rand | install`, never typed or pasted; the ACL
gets their SHA-256; the api/worker/bankfeed passwords live in `/run/ggpin-pw` (RAM) until `env-set.sh
--redis-url` has written REDIS_URL, then are shredded; only `ops`'s stays, in
`/etc/ggpin/redis_ops_password`, for the preflight). Redis does not slow down AUTH attempts, so the only protection is that each
password is 256 random bits; checking that every REDIS_URL password is at least 64 hex characters is the
preflight's job (P11-S6-F). No user holds `ACL LOAD` (admin), so a changed file needs
`docker compose restart redis` (a short outage: api producers fail fast, `enableOfflineQueue=false`; AOF
keeps the queues; pick a quiet window). Adding only key patterns, passwords kept: `vps/README-3.md` B-1.

Rollout order: the ACL goes in LAST, after the new code runs everywhere: deploy api → fulfillment and
bankfeed → only then `restart redis` with the ACL file. Loaded before the old workers are replaced, the
old fulfillment still writes to `bull:notify` (before the per-producer notify queues), gets `NOPERM`, and
its notifier swallows the error: the owner's alert is lost silently. Runbook: P11-S6-F.

| User          | Can                                                                                                                                                                                                                                                                                                                    | Why                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `default`     | nothing (`off`, no password, `-@all`)                                                                                                                                                                                                                                                                                  | an unauthenticated connection gets `NOAUTH`                                                |
| `healthcheck` | `PING`, no password, no keys                                                                                                                                                                                                                                                                                           | the compose healthcheck (`--pass x` is ignored for a `nopass` user)                        |
| `ops`         | `ACL DRYRUN`, `ACL LOG` only (Q4 = A)                                                                                                                                                                                                                                                                                  | preflight checks a role's rights and reads denials; cannot read keys or change users       |
| `api`         | its queues `fulfill-order`, `validate-recipient`, `tg-outbox`, `notify`, `notify-fulfillment`, `notify-bankfeed`; its caches (below); read-only `bankfeed:*`, `worker:heartbeat`, `fragment:health`, `adapter:health:*`                                                                                                | producer of fulfill-order/validate-recipient, consumer of tg-outbox and every notify queue |
| `worker`      | queues `fulfill-order`, `validate-recipient`, `price-sync`, `fragment-keepalive`, `reconcile`, `notify-fulfillment`; `worker:heartbeat`, `lock:order:*`, `lock:ton-wallet`, `fulfill:abandoned:*`, `fragment:health`, `adapter:health:*`, `fixed-price:below:*` (D-87); `SCAN`; only `DEL` on `wallet:*` and `coins:*` | fulfillment role (D-76)                                                                    |
| `bankfeed`    | queues `bank-message`, `card-limit`, `topup-expire`, `payment-reconcile`, `notify-bankfeed`; `bankfeed:*`, `lock:bank-feed`; only `DEL` on `wallet:*`                                                                                                                                                                  | P2P role (D-76)                                                                            |

api's own keys: `worker:watchdog:*`, `wallet:*`, `coins:*` (phase 10 cashback coin balance), `rl:*`, `rcpt:*`, `owner-otp:*`, `tg:login-contact:*`,
`tg-outbox:chat:*`, `payments:methods`, and the admin panel's `admin-otp:*`, `admin-otp-daily:*`,
`adm:login-origin:*`, `adm:log:*`, `adm:dash:*` (p9), and the admin login and session guards'
`adm:login-fail:*`, `adm:login-cleanup`, `adm:session-ip:*`, `adm:alert:*` (K15). A queue is `~bull:<name>:*` (BullMQ default prefix `bull`, every
key of a queue sits under it). Queue names: `packages/shared/src/queues.ts`. Key owners (who reads,
writes or only deletes each prefix): `packages/shared/src/redis-key-owners.ts`; its unit test fails when a
role line's `~`/`%R~`/selector/`&` tokens differ from the map by even one token or carry a wildcard
(`~*`, `allkeys`, `~bull:*`, `&*`), `redis-key-scan.test.ts` fails when the api, worker or shared sources
build a key the map does not have, and `npm run test:roles -w worker` runs the deny matrix from it.

Rules shared by api, worker and bankfeed, and why:

- `+@all -@dangerous -@admin -@pubsub`: data commands only. `@dangerous` (Redis 7.4.12 `ACL CAT`)
  holds `KEYS`, `FLUSHALL`, `FLUSHDB`, `CONFIG`, `DEBUG`, `MONITOR`, `SHUTDOWN`, `ACL *`, `CLIENT LIST`,
  `CLIENT KILL`, `CLIENT PAUSE`, `SORT`, `SWAPDB`, `MIGRATE`, `RESTORE`, replication. No channels
  (`resetchannels`, no `&`).
- `+info`: BullMQ reads `INFO` on every connection (version and `maxmemory-policy` check). `INFO` takes no
  subcommand, so it cannot be narrowed; it shows server stats and key counts, never key names or values.
- `-client +client|setname +client|setinfo`: the only `CLIENT` calls seen (ioredis sends `SETINFO`
  lib-name/ver, BullMQ names its connections). `CLIENT TRACKING`, `LIST`, `KILL`, `PAUSE` stay denied.
- `-function -fcall -fcall_ro -script`: no server-side code that outlives a call (`SCRIPT LOAD`), no
  wiping or killing another service's scripts, no Lua debugger (`SCRIPT DEBUG SYNC` blocks the whole
  server while a session runs). ioredis and BullMQ never send `SCRIPT`: a script runs as `EVALSHA` and,
  on `NOSCRIPT`, falls back to `EVAL` (proved by the role suites with an empty `ACL LOG`). `EVAL`/`EVALSHA` stay: BullMQ and our locks/counters are Lua,
  and every `redis.call` inside a script is checked against the same key patterns. A key named in
  `KEYS` is refused before the script runs (`NOPERM`, `context=toplevel`); a key the script builds itself
  fails as `ERR ACL failure in script: No permissions to access a key` (Redis 7.4.12, `context=lua`).
- `-select -move -copy` and `databases 1` (redis.conf): only DB 0 exists and no role can switch, move or
  copy into another DB, so nothing can be hidden from the other roles' patterns in DB 1–15. ioredis sends
  `SELECT` only for a non-zero `db`, and every prod `REDIS_URL` has no `/<db>`. The e2e suites' DB numbers
  (3, 12, 13, 15) belong to the dev/test Redis (root `docker-compose.yml`, CI service containers), which
  never loads this redis.conf.
- `-dbsize -memory -object -lolwut -command -cluster -wait -waitaof`: server introspection and
  replication/cluster commands no code calls (`MEMORY USAGE` and `OBJECT` would reach only the
  role's own keys, but nothing needs them; `DBSIZE` and `MEMORY STATS` describe the whole server). `TIME`, `PING`, `ECHO` stay (a script and the
  sweeper read `TIME`). `INFO` still shows key counts per DB (BullMQ needs it, see above).
- `proto-max-bulk-len 8mb` (redis.conf): an accidental huge value (a bug) fails at once instead of eating
  `maxmemory`. It does not stop a compromised role, which can still fill memory with many values,
  `APPEND` or Lua (`string.rep`): accepted residual, like any role's ability to load Redis.
- Client limits (redis.conf, CR #6 / SA L-4): `maxclients 256` (steady ~51 connections: api 16, worker 18,
  bankfeed 15, healthchecks 2; ~135 estimated during a deploy with a CLI run), `maxmemory-clients 32mb`
  (client buffers count toward `maxmemory`; Redis drops the biggest client instead of refusing every
  write), `client-query-buffer-limit 32mb` (default 1gb; must stay >= `proto-max-bulk-len`),
  `timeout 0` (api producer connections idle for hours with the offline queue off).
- `-randomkey`; `-scan` for api and bankfeed: whole-keyspace commands ignore key patterns and would reveal
  other services' key names. Only the worker keeps `SCAN` (`order-lock-keys.ts`, `MATCH lock:order:*`).
- `(+del %W~wallet:*)` (a selector) for worker and bankfeed: they invalidate the balance cache after a
  ledger write and can do nothing else with it (no `GET`, `SET`, `UNLINK`, `EXPIRE`). Balance decisions
  read the DB anyway; the cache is display only.
- `(+del %W~coins:*)` (a selector) for the worker only (phase 10, D-79): it drops the buyer's cashback coin
  cache after the EARN of a delivery it commits (`rewards/coins-cache-invalidator.ts`), nothing else. The
  bankfeed never writes coins, so it has no `coins:*` token; the api owns the key (`~coins:*`, `coins-cache.ts`).
- `%R~` for api on `bankfeed:*`, `worker:heartbeat`, `fragment:health`, `adapter:health:*` (the supplier health the admin
  catalog shows): api reads health, never fakes it.

Operating it:

- Denials: `ops` reads them. Its password lives in `/etc/ggpin/redis_ops_password` (root, 0400), never
  in an env file, and reaches redis-cli on stdin, so it never shows in a process list:

  ```bash
  sudo cat /etc/ggpin/redis_ops_password | $C exec -T redis redis-cli --user ops --askpass ACL LOG 20
  ```

  `ACL DRYRUN <user> <command> <args>` answers `OK` or the denial without running anything.

- `ops` can also `ACL LOG RESET` (same command): a reset erases denial history; preflight should never do it.
- A missing pattern shows as `NOPERM` in the service log and in `ACL LOG` (`reason=key`/`command`); a new
  key prefix or queue in code needs a line change here first.
- Every service registers only its own queues (P11-S6-A): opening a BullMQ `Queue` writes its `meta`
  hash, so a foreign queue is a `NOPERM` that BullMQ swallows silently (seen only in `ACL LOG`).

## Single replica (D-52 (8))

fulfill-order (worker) and the bank-feed listener (bankfeed) run as exactly one container each: `replicas: 1`

- a fixed `container_name`, so `--scale worker=2` fails instead of starting a second consumer. The worker
  is pinned to `BANK_FEED_MODE=off`, so only bankfeed can ever listen.

## Reserved services (not defined yet, so nothing half-configured can start)

- backup (P11-S9): WAL archive (PITR) + daily encrypted dump, off-site (D-73 (8)); networks
  `data-workers` + its own egress to the off-site store; its keys only in its own secrets; the
  postgresql.conf `archive_*` settings change with it.
- umami (P11-S15): analytics on edge behind the proxy, its own database/role on postgres; no other
  service's secrets.
