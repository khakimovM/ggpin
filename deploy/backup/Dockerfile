# ggpin backup image (P11-S9): the production PostgreSQL image (same pg_dump/pg_basebackup major and
# minor as the server) plus the static restic binary. Build context: deploy/backup/.
#   docker build --pull=false -t ggpin-backup:<tag> deploy/backup
# Published to the private registry by digest like every other image (BACKUP_IMAGE in compose.env).
ARG POSTGRES_IMAGE=postgres:16.15-alpine@sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685
ARG RESTIC_IMAGE=restic/restic:0.18.1@sha256:39d9072fb5651c80d75c7a811612eb60b4c06b32ffe87c2e9f3c7222e1797e76

FROM ${RESTIC_IMAGE} AS restic

FROM ${POSTGRES_IMAGE}
# Statically linked Go binary: no libc dependency on the Alpine base.
COPY --from=restic --chown=0:0 --chmod=0755 /usr/bin/restic /usr/local/bin/restic
COPY --chown=0:0 --chmod=0755 bin/ /opt/backup/bin/
COPY --chown=0:0 --chmod=0644 sql/ /opt/backup/sql/
# Mount points of the backup volumes, owned by uid 70 (backup-init chowns existing volumes too).
# COPY --chmod applies to the copied directory too: 0644 would leave sql/ untraversable.
RUN mkdir -p /wal-archive /backup-state /scratch /restic-cache \
 && chown 70:70 /wal-archive /backup-state /scratch /restic-cache \
 && chmod 0750 /wal-archive /scratch /restic-cache && chmod 0755 /backup-state /opt/backup/sql
# The scripts run as the postgres uid (70): it can read the WAL archive written by the server and
# the redisdata volume through group 999 (group_add in compose.backup.yml), and owns nothing else.
USER 70:70
ENV HOME=/tmp
ENTRYPOINT []
CMD ["/opt/backup/bin/backup-loop.sh"]
