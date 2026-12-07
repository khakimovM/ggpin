#
# ggpin worker image (apps/worker). Build context = repo root:
#   docker build -f apps/worker/Dockerfile -t ggpin-worker .                    # runtime image (default)
#   docker build -f apps/worker/Dockerfile --target migrate -t ggpin-migrate .  # `prisma migrate deploy` job
#
# No `# syntax=` directive on purpose: the Dockerfile frontend built into BuildKit is used, so
# nothing is pulled by a floating tag at build time (this file needs no newer frontend feature).
#
# The worker is the only process that holds wallet keys, supplier secrets and the bank-feed
# Telegram session (CLAUDE.md invariant 7). Nothing secret is baked in: every value arrives as an
# environment variable or a Docker secret file at run time (BANK_FEED_ENC_KEY_FILE).

ARG NODE_IMAGE=node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9

# ---------------------------------------------------------------------------------------------
# base: openssl (Prisma) + CA certificates, the start of every builder.
# compilers: base + the compiler and python for node-gyp, installed BEFORE any manifest is copied,
# so a package.json change does not download them again (the images themselves are unchanged).
# manifests: base + every workspace manifest, so `npm ci` can validate the lockfile while
# installing only the workspaces a stage asks for.
# ---------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && apt-get clean \
 && find /var/lib/apt/lists -type f -delete
WORKDIR /app

FROM base AS compilers
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential python3 \
 && apt-get clean \
 && find /var/lib/apt/lists -type f -delete

FROM base AS manifests
COPY package.json package-lock.json ./
COPY apps/worker/package.json apps/worker/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/admin/package.json apps/admin/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY packages/i18n/package.json packages/i18n/
COPY packages/ui/package.json packages/ui/
COPY e2e/flow/package.json e2e/flow/

# ---------------------------------------------------------------------------------------------
# toolchain: compilers + the manifests (copied from that stage). Only the stages that compile
# better-sqlite3 derive from it; the runtime and migrate images never see a compiler.
#
# better-sqlite3 (always loaded by @mtcute/node) is compiled from source against the headers that
# ship inside this image. Its own install script would download an unverified prebuilt binary
# from GitHub (prebuild-install), and that binary would run inside the process holding the
# session key. So `npm ci` runs with --ignore-scripts and node-gyp builds the module directly:
# no npm "build-from-source" config is involved (npm 12 warns that it is unknown), and the
# binary's inputs are the lockfile (integrity-checked npm tarballs) and the base image only.
# ---------------------------------------------------------------------------------------------
FROM compilers AS toolchain
COPY --from=manifests /app /app

# ---------------------------------------------------------------------------------------------
# deps-prod: production dependencies only (no typescript, no prisma CLI, no nest CLI).
# npm installs `prisma` and `typescript` here anyway because they are optional peers of
# @prisma/client that the lockfile resolves; the generated client (adapter-pg) does not use them
# at run time, so they and their exclusive dependency tree are deleted explicitly (the smoke test
# proves the client still loads). `--omit=peer` (CR F6) keeps any package that only a peer edge
# would pull in out of the image. Every peer the worker really needs at run time (@ton/core and
# @ton/crypto for @ton/ton, rxjs and reflect-metadata for Nest) is also a direct dependency of
# apps/worker, so it stays; `prisma`/`typescript` are not flagged peer in the lockfile (other
# workspaces use them directly), hence the explicit delete below remains necessary.
# ---------------------------------------------------------------------------------------------
FROM toolchain AS deps-prod
RUN npm ci --omit=dev --omit=peer --ignore-scripts -w worker -w @repo/db -w @repo/shared \
      --include-workspace-root --no-audit --no-fund \
 && npm cache clean --force \
 && (cd node_modules/better-sqlite3 \
      && node "$(npm root -g)/npm/node_modules/node-gyp/bin/node-gyp.js" rebuild --release \
           --nodedir=/usr/local) \
 && cd node_modules \
 && rm -r prisma typescript effect valibot @electric-sql \
      @prisma/dev @prisma/studio-core @prisma/engines @prisma/fetch-engine @prisma/config \
      @prisma/query-plan-executor @prisma/streams-local \
      .bin/prisma .bin/tsc .bin/tsserver \
 && cd .. \
 && node -e "require('better-sqlite3')(':memory:').close()" \
 && find node_modules/better-sqlite3/deps node_modules/better-sqlite3/src \
      node_modules/better-sqlite3/build/Release/obj* node_modules/better-sqlite3/build/Release/.deps \
      -prune -exec rm -r {} + \
 && node -e "require('better-sqlite3')(':memory:').close()"

# ---------------------------------------------------------------------------------------------
# build: full install, then shared -> prisma generate -> db -> nest build.
# ---------------------------------------------------------------------------------------------
FROM manifests AS build
# Scripts stay off; only the Prisma packages need theirs (engine download for `prisma generate`).
RUN npm ci --ignore-scripts -w worker -w @repo/db -w @repo/shared --include-workspace-root \
      --no-audit --no-fund \
 && npm rebuild @prisma/engines prisma --foreground-scripts \
 && npm cache clean --force
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/db packages/db
COPY apps/worker apps/worker
RUN npm run build -w @repo/shared \
 && CHECKPOINT_DISABLE=1 npm run db:generate -w @repo/db \
 && npm run build -w @repo/db \
 && npm run build -w worker
# The inject CLI writes synthetic bank notifications as if the bank bot sent them (D-52): it must
# not exist in a production image. Drop its compiled files, then fail the build if any trace stays
# (a file name, or any remaining module that still requires one of them).
# The same for the owner-only Fragment recorder (plan S0b, S-9): cli/fragment-record* and its env
# guard config/fragment-record-env.*. adapters/fragment/* stays (the S8 adapter needs it). The build
# emits no comments (tsconfig.build.json removeComments), so both checks are strict: a module that
# loads the recorder fails first with its own message, then ANY remaining mention fails.
RUN cd apps/worker/dist \
 && find . \( -name 'bank-feed-inject.*' -o -name 'inject-args.*' -o -name 'inject-text.*' \
      -o -name 'inject-guard.*' -o -path './cli/fragment-record*' \
      -o -path './config/fragment-record-env.*' \) -type f -delete \
 && if [ -n "$(find . -name '*inject*' -type f)" ]; then echo 'inject files left in dist' >&2; exit 1; fi \
 && if [ -n "$(find . -name '*fragment-record*' -type f)" ]; then \
      echo 'fragment-record files left in dist' >&2; exit 1; fi \
 && if grep -rIl -e 'bank-feed-inject' -e 'inject-args' -e 'inject-text' -e 'inject-guard' . ; then \
      echo 'dist still references the inject CLI' >&2; exit 1; fi \
 && if grep -rIEn -e '(require\(|import\(|from )[^;]*fragment-record' . ; then \
      echo 'dist still loads the fragment recorder' >&2; exit 1; fi \
 && if grep -rIn -e 'fragment-record' . ; then \
      echo 'dist still references the fragment recorder' >&2; exit 1; fi \
 && test -f main.js && test -f cli/bank-feed-login.js && test -f healthcheck/healthcheck.js

# ---------------------------------------------------------------------------------------------
# migrate: one-shot `prisma migrate deploy` + `deploy/postgres/grants.sql` (explicit deploy step,
# run BEFORE the new worker/api start):  docker compose run --rm migrate
# Deliberately NOT derived from `build`: it holds only the @repo/db workspace's dependencies
# (prisma CLI + schema-engine), `packages/db/prisma` (schema + migrations), `prisma.config.ts` and
# grants.sql. No worker source, no inject CLI, no compiler. Needs DATABASE_URL only, of the table
# owner ggpin_owner (deploy/postgres/roles.sql, P11-S6). Never `migrate reset`.
#
# Supply-chain note: the schema-engine binary is downloaded by @prisma/engines' postinstall from
# binaries.prisma.sh and verified only against the .sha256 file served next to it, i.e. outside
# the lockfile's integrity chain. It runs with the DDL owner's database URL (ggpin_owner, never a
# runtime role), so this container stays on the internal network.
# The engines postinstall swallows download and checksum errors, so the build itself fails when no
# schema-engine binary came out of it (not the first deploy), and the binary is pinned by its own
# sha256 below (P11-S6-G, S7d audit L-1): exactly ONE schema-engine-* file, the debian-openssl-3.0.x
# one (this base image), with this hash. A changed binary (another engines version, a swapped file
# on binaries.prisma.sh or on the way) fails the build instead of reaching the DDL owner's URL.
# Hash source (trust on first use, 2026-11-30): computed with `sha256sum` from the binary inside
# four local migrate images built from this lockfile (@prisma/engines 7.10.1, engines commit
# d1b3f377ca835d73fd50954a5e22128b9ebdd6b8) on 2026-11-10, -25 and -26 (x2); all four identical.
# Cross-check (security audit, 2026-11-30): equal to Prisma's published .sha256 for that commit and
# debian-openssl-3.0.x (same host that serves the binary, so not an independent source).
# linux/amd64 ONLY: an arm64 build gets another binary and fails here on purpose (add its own hash).
# A Prisma upgrade changes it: rebuild once, compare the new binary's hash with the .sha256 file
# Prisma serves for that commit, and update the line in the same change as the lockfile.
# No --include-workspace-root: the root devDependencies (turbo, eslint, prettier, husky, ...)
# would land in the image that holds the DDL owner's URL (S7d audit L-2).
# CHECKPOINT_DISABLE: the Prisma CLI would otherwise report usage on every command.
# ---------------------------------------------------------------------------------------------
FROM manifests AS migrate-deps
RUN npm ci --ignore-scripts -w @repo/db --no-audit --no-fund \
 && npm rebuild @prisma/engines prisma --foreground-scripts \
 && npm cache clean --force \
 && test "$(find node_modules/@prisma/engines -maxdepth 1 -type f -name 'schema-engine-*' | wc -l)" -eq 1 \
 && echo '7116e00278a793ee13db6f0a732c1aaec10f795a37bc02e3a7df3b06b2f1311f  node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x' \
      | sha256sum -c - \
 && test ! -e node_modules/.bin/turbo && test ! -e node_modules/.bin/eslint \
 && test ! -e node_modules/.bin/prettier && test ! -e node_modules/.bin/husky

FROM ${NODE_IMAGE} AS migrate
ENV NODE_ENV=production CHECKPOINT_DISABLE=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && apt-get clean \
 && find /var/lib/apt/lists -type f -delete
# uid/gid 10005: the migrate job's own id, never a host login account (it holds the DDL owner's
# DATABASE_URL in its environment). A passwd entry without home or shell, like the worker uids.
RUN groupadd --system --gid 10005 ggpin-migrate \
 && useradd --system --uid 10005 --gid 10005 --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin ggpin-migrate
WORKDIR /app
COPY --from=migrate-deps /app/node_modules node_modules
COPY --from=migrate-deps /app/package.json ./
COPY --from=migrate-deps /app/packages/db/package.json packages/db/
COPY packages/db/prisma/schema.prisma packages/db/prisma/
COPY packages/db/prisma/migrations packages/db/prisma/migrations
COPY packages/db/prisma.config.ts packages/db/
# P11-S6: the runtime roles' grants and the LedgerEntry/AuditLog/Payment row-level security,
# re-applied after every migration by the same owner role (DATABASE_URL = ggpin_owner). The only
# file of deploy/ the build context lets in (.dockerignore).
COPY deploy/postgres/grants.sql /app/deploy/postgres/grants.sql
# Nothing here is owned by or writable for 10005 (the job only reads its schema, migrations and grants.sql).
RUN if find /app \( -uid 10005 -o -gid 10005 -o \( -perm -0002 ! -type l \) \) -print | grep . ; then \
      echo 'a file in /app is owned by or writable for the migrate uid' >&2; exit 1; fi \
 && test -s /app/deploy/postgres/grants.sql
WORKDIR /app/packages/db
USER 10005:10005
# Two steps, the second only after the first succeeded: `migrate deploy` (DDL, each migration in its
# own transaction), then grants.sql in ONE transaction through `prisma db execute` (same Prisma CLI
# and config; this image has no psql and gets no new dependency). grants.sql refuses a table it has
# no decision for, so a migration that adds a table without its grants fails this job before the new
# api/worker start. A failed grants step leaves the schema migrated and the previous grants in
# place: fix grants.sql and run the job again (both steps are idempotent).
CMD ["/bin/sh", "-c", "/app/node_modules/.bin/prisma migrate deploy && exec /app/node_modules/.bin/prisma db execute --file /app/deploy/postgres/grants.sql"]

# ---------------------------------------------------------------------------------------------
# runtime (default target): production node_modules + compiled output, no compiler, no CLIs.
# ---------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
# openssl: Prisma needs libssl detection. tini: PID 1 that forwards SIGTERM/SIGINT to node
# (graceful shutdown) and reaps zombies.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl tini \
 && apt-get clean \
 && find /var/lib/apt/lists -type f -delete
# One image, two container uids (SA H-1), never a host login account (preflight.sh checks both):
# 10003 = the worker (fulfillment, wallet keys), 10004 = the bankfeed role (compose `user:`). Each
# has a passwd entry (os.userInfo() works) with no home and no shell. Neither owns any file here:
# the root filesystem is read-only in production and the only writable place is the /tmp tmpfs.
RUN groupadd --system --gid 10003 ggpin-worker \
 && useradd --system --uid 10003 --gid 10003 --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin ggpin-worker \
 && groupadd --system --gid 10004 ggpin-bankfeed \
 && useradd --system --uid 10004 --gid 10004 --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin ggpin-bankfeed
WORKDIR /app
# Manifests + production node_modules (root and per-workspace ones, workspace symlinks kept).
COPY --from=deps-prod /app /app
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/packages/db/dist packages/db/dist
COPY --from=build /app/apps/worker/dist apps/worker/dist
# Defence in depth: the runtime image must not contain the inject CLI, the Fragment recorder, a
# secret-looking file outside node_modules, typescript or the prisma CLI; the build fails otherwise.
RUN if find /app -path '*/node_modules' -prune -o \( -name '*inject*' -o -name '*fragment-record*' \
      -o -name '.env' -o -name '.env.*' \
      -o -name '*.pem' -o -name '*.key' -o -name '*.session*' -o -name '*.sqlite*' -o -name '*.blob' \
      -o -name 'mtcute-test.json' \) -print | grep . ; then \
      echo 'forbidden file in runtime image' >&2; exit 1; fi \
 && test ! -e /app/node_modules/typescript \
 && test ! -e /app/node_modules/.bin/prisma \
 && test ! -e /app/node_modules/.bin/tsc \
 && if find /app \( -uid 10003 -o -uid 10004 -o -gid 10003 -o -gid 10004 -o \( -perm -0002 ! -type l \) \) \
      -print | grep . ; then echo 'a file in /app is owned by or writable for a container uid' >&2; exit 1; fi
WORKDIR /app/apps/worker
# D-76 (6): this image runs WORKER_ROLE=fulfillment and WORKER_ROLE=bankfeed. preflight.sh reads the
# label of the WORKER_IMAGE it is about to start and refuses an image without it (an old image
# under the new compose would start a full worker twice), and a compose file without both roles.
LABEL uz.ggpin.worker-roles="fulfillment,bankfeed"
# Numeric, so `docker inspect` and preflight see the uid itself; compose runs bankfeed as 10004.
USER 10003:10003
# Healthy = this role's own Redis heartbeat key exists (10 s beat, 30 s TTL): worker:heartbeat for
# fulfillment, bankfeed:process-heartbeat for bankfeed (valid in every BANK_FEED_MODE). Needs only
# REDIS_URL and WORKER_ROLE (the boot's NODE_ENV rule) and prints no secret.
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD ["node", "dist/healthcheck/healthcheck.js"]
# No EXPOSE: the worker has no HTTP surface and no public port.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
