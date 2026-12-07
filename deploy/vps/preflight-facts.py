"""Facts of the compose project as compose renders it (P11-S5 rounds 4-5). READ-ONLY, stdlib only.
preflight-compose.sh: python3 -I preflight-facts.py <resolved.json> <unresolved.json> <deploy-dir> <project>
The JSON arguments are pipes carrying `docker compose config --format json` of EVERY profile (the
second with --no-env-resolution: it keeps env_file paths). Round 5 (CR #1, SA S5E-1/3): an ALLOWLIST.
Every service key, mount and network, every top-level volume and network must be one this stack uses
(the tables below = deploy/compose.prod.yml, backup/compose.backup.yml, monitor/compose.monitor.yml);
command, entrypoint and healthcheck equal the repo's. Anything else is an ERR line (a preflight FAIL):
a compose change these tables do not know fails until they learn it. One fact per line, tab-separated,
NEVER an environment value. preflight-envfacts.py: repo equality and environment names (round 6)."""

import json
import re
import sys
from urllib.parse import urlsplit

SAFE = re.compile(r"^[A-Za-z0-9_.:/@+=,~-]{1,400}$")
NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,200}$")
CRED = re.compile(r"^[a-z][a-z0-9+.-]*://[^/@\s]*:[^/@\s]*@", re.I)
# URL user names that may be printed (deploy/postgres/roles.sql, deploy/env/redis-users.acl.example):
# anything else may be a password typed into the user field (CR #4).
KNOWN_USERS = {"ggpin_api", "ggpin_fulfillment", "ggpin_bankfeed", "ggpin_owner", "ggpin_backup",
               "api", "worker", "bankfeed", "ops", "healthcheck", "default"}

COMMON = {"image", "user", "environment", "env_file", "secrets", "volumes", "networks", "tmpfs",
          "read_only", "cap_drop", "cap_add", "security_opt", "ulimits", "logging", "restart",
          "depends_on", "mem_limit", "pids_limit", "stop_grace_period", "command", "entrypoint",
          "healthcheck", "profiles"}
EXTRA = {"proxy": {"sysctls", "ports"}, "worker": {"container_name", "deploy"},
         "bankfeed": {"container_name", "deploy"}, "postgres": {"shm_size"}, "monitor": {"working_dir"},
         "monitor-init": {"network_mode"}, "backup-init": {"network_mode"}, "backup": {"group_add"}}
PROFILES = {"migrate": ["migrate"], "backup-restore": ["restore"]}
PG = ["postgres", "-c", "config_file=/etc/postgresql/postgresql.conf"]
PG_ARCHIVE = PG + ["-c", "archive_mode=on", "-c", 'archive_command=sh /opt/backup/archive-wal.sh "%p" "%f"',
                   "-c", "archive_timeout=60"]
RD = ["redis-server", "/usr/local/etc/redis/redis.conf"]
COMMAND = {"postgres": [PG, PG_ARCHIVE],
           "redis": [RD, ["sh", "-c", "umask 0027 && chgrp 999 /data && chmod -R g+rX,o-rwx /data && exec " + " ".join(RD)]],
           "monitor": [["node", "/opt/monitor/monitor.mjs"]]}
ENTRYPOINT = {"monitor-init": [["chown", "10006:10006", "/monitor-state"]],
              "backup-init": [["sh", "-c", "chown 70:70 /wal-archive /backup-state /scratch /restic-cache"]]}
HEALTH = {"postgres": ["CMD", "pg_isready", "-q", "-h", "127.0.0.1", "-U", "ggpin", "-d", "ggpin"],
          "redis": ["CMD-SHELL", "redis-cli --no-auth-warning --user healthcheck --pass x ping | grep -qx PONG"]}
HEALTH_KEYS = {"test", "interval", "timeout", "retries", "start_period", "start_interval"}
CAP_ADD = {"monitor-init": ["CHOWN"], "backup-init": ["CHOWN"]}  # S9 L4: redis sets its own files' group read
NETWORKS = {"proxy": {"ingress", "edge"}, "api": {"edge", "data-api", "egress"}, "web": {"edge"},
            "admin": {"edge"}, "worker": {"data-workers", "egress"}, "bankfeed": {"data-workers", "egress"},
            "migrate": {"data-workers"}, "postgres": {"data-api", "data-workers", "data-backup"},
            "redis": {"data-api", "data-workers"}, "backup": {"data-backup", "egress"},
            "backup-restore": {"egress"}, "monitor": {"monitor-egress"}}
FIXED_IP = {("proxy", "edge"), ("backup", "data-backup")}
INTERNAL_NETS = {"edge", "data-api", "data-workers", "data-backup"}
TOP_NETS = INTERNAL_NETS | {"ingress", "egress", "monitor-egress"}
TOP_VOLS = {"pgdata", "redisdata", "caddy_data", "wal_archive", "backup_state", "backup_scratch",
            "restic_cache", "monitor_state"}
# Named volumes per service: (volume, target, read_only).
BACKUP_VOLS = (("wal_archive", "wal-archive"), ("backup_state", "backup-state"), ("backup_scratch", "scratch"),
               ("restic_cache", "restic-cache"))
VOLS = {"proxy": {("caddy_data", "/data", False)},
        "postgres": {("pgdata", "/var/lib/postgresql/data", False), ("wal_archive", "/wal-archive", False)},
        "redis": {("redisdata", "/data", False)},
        "backup-init": {(v, "/" + t, False) for v, t in BACKUP_VOLS},
        "backup": {(v, "/" + t, False) for v, t in BACKUP_VOLS} | {("redisdata", "/redis-data", True)},
        "monitor-init": {("monitor_state", "/monitor-state", False)},
        "monitor": {("backup_state", "/backup-state", True), ("monitor_state", "/monitor-state", False)}}
# Read-only bind mounts per service: (source relative to the deploy dir, or {state} = the monitor's
# host state directory, target).
BINDS = {"proxy": {("proxy/Caddyfile", "/etc/caddy/Caddyfile")},
         "postgres": {("postgres/postgresql.conf", "/etc/postgresql/postgresql.conf"),
                      ("postgres/pg_hba.conf", "/etc/postgresql/pg_hba.conf"),
                      ("backup/bin/archive-wal.sh", "/opt/backup/archive-wal.sh")},
         "redis": {("redis/redis.conf", "/usr/local/etc/redis/redis.conf")},
         "monitor": {("monitor/" + f, "/opt/monitor/" + f)
                     for f in ("monitor.mjs", "checks.mjs", "notify.mjs", "messages.uz.json")}
         | {("{state}", "/host-state")}}


def safe(v):
    """A printable token (no tab, newline or space); anything else is replaced by '?'."""
    s = "" if v is None else str(v)
    return s if SAFE.match(s) else "?"


def out(*cols):
    print("\t".join(cols))


def err(svc, msg):
    out("ERR", (svc + ": " if svc else "") + msg)


def load(path, label):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = None
    if not isinstance(data, dict) or not isinstance(data.get("services"), dict):
        err("", label + ": no valid rendered config (docker compose config failed: run it by hand)")
        return None
    return data


def env_items(svc):
    env = svc.get("environment") or {}
    if isinstance(env, list):  # compose renders a mapping; a list is handled anyway
        return [tuple((e.split("=", 1) + [""])[:2]) for e in env if isinstance(e, str)]
    if isinstance(env, dict):
        return [(k, "" if v is None else str(v)) for k, v in env.items()]
    return []


def lst(v):
    """command/entrypoint/test as a list (None and [] are the same: the image's own)."""
    return [] if v is None else ([str(x) for x in v] if isinstance(v, list) else [str(v)])


def joined(v):
    return ",".join(safe(x) for x in lst(v))


def check_runtime(n, svc, project):
    allowed = COMMON | EXTRA.get(n, set())
    for k, v in svc.items():
        if not (k.startswith("x-") or k in allowed or v in (None, False, "", [], {})):
            err(n, "service key '" + safe(k) + "' is not allowed here (post_start, pre_stop, configs, volumes_from,"
                " ports, privileged, namespaces, devices, sysctls, extra_hosts, dns, ...)")
    if svc.get("read_only") is not True:
        err(n, "read_only is not true")
    if lst(svc.get("cap_drop")) != ["ALL"]:
        err(n, "cap_drop is not [ALL]")
    if sorted(lst(svc.get("cap_add"))) != CAP_ADD.get(n, []):
        err(n, "cap_add '" + joined(svc.get("cap_add")) + "' (allowed: " + ",".join(CAP_ADD.get(n, ["none"])) + ")")
    if lst(svc.get("security_opt")) != ["no-new-privileges:true"]:
        err(n, "security_opt is not exactly [no-new-privileges:true] (seccomp/apparmor/label never)")
    lg = svc.get("logging") or {}
    if lg and (lg.get("driver") != "local" or set(lg.get("options") or {}) - {"max-size", "max-file"}):
        err(n, "logging is not driver local with max-size/max-file")
    if set(svc.get("ulimits") or {}) - {"core"}:
        err(n, "ulimits other than core")
    if lst(svc.get("profiles")) != PROFILES.get(n, []):
        err(n, "profiles '" + joined(svc.get("profiles")) + "' (only migrate: [migrate], backup-restore: [restore])")
    for key, table in (("command", COMMAND), ("entrypoint", ENTRYPOINT)):
        if lst(svc.get(key)) not in table.get(n, [[]]):
            err(n, key + " differs from the repo's compose files")
    hc = svc.get("healthcheck") or {}
    if n in HEALTH:
        if lst(hc.get("test")) != HEALTH[n] or set(hc) - HEALTH_KEYS:
            err(n, "healthcheck differs from the repo's compose files")
    elif hc:
        err(n, "healthcheck set (the image's HEALTHCHECK applies; only postgres and redis set one)")
    want = {"worker": project + "-worker", "bankfeed": project + "-bankfeed"}.get(n)
    if svc.get("container_name") and svc["container_name"] != want:
        err(n, "container_name is not " + str(want))
    dep = svc.get("deploy") or {}
    if dep and (dep.get("replicas") != 1 or any(v for k, v in dep.items() if k != "replicas")):
        err(n, "deploy other than replicas: 1")
    sc = svc.get("sysctls") or {}
    if sc and {str(k): str(v) for k, v in sc.items()} != {"net.ipv4.ip_unprivileged_port_start": "0"}:
        err(n, "sysctls other than net.ipv4.ip_unprivileged_port_start=0")
    if svc.get("working_dir") and svc["working_dir"] != "/opt/monitor":
        err(n, "working_dir is not /opt/monitor")
    if svc.get("group_add") and lst(svc["group_add"]) != ["999"]:
        err(n, "group_add other than [999] (the Redis files' group)")
    if svc.get("network_mode") and svc["network_mode"] != "none":
        err(n, "network_mode " + safe(svc["network_mode"]) + " (only none, for the one-shot init helpers)")
    ports = svc.get("ports") or []
    tcp = sorted(str(p.get("target")) for p in ports if isinstance(p, dict) and p.get("protocol", "tcp") == "tcp")
    if ports and (tcp != ["443", "80"] or len(ports) != 2):
        err(n, "ports other than tcp 80 and 443")


def check_mounts_networks(n, svc, deploy, project):
    binds = {(deploy + "/" + s if s != "{state}" else s, t) for s, t in BINDS.get(n, set())}
    states = {"/var/lib/ggpin-monitor/state", "/var/lib/" + project + "-monitor/state"}
    for vol in svc.get("volumes") or []:
        if not isinstance(vol, dict):
            err(n, "a volume entry compose did not render as a mapping")
            continue
        typ, src, tgt, ro = vol.get("type"), str(vol.get("source")), str(vol.get("target")), bool(vol.get("read_only"))
        extra = set(vol) - {"type", "source", "target", "read_only", "bind", "volume"}
        extra |= set(vol.get("bind") or {}) - {"create_host_path"}
        extra |= set(vol.get("volume") or {}) - {"nocopy"}
        if extra:
            err(n, "mount " + safe(tgt) + " has option(s) " + ",".join(sorted(safe(e) for e in extra)))
            continue
        if typ == "volume" and (src, tgt, ro) in VOLS.get(n, set()):
            continue
        if typ == "bind" and ro and ((src, tgt) in binds or (src in states and ("{state}", tgt) in binds)):
            out("BIND", n, safe(src))
            continue
        err(n, "mount " + safe(typ) + " " + safe(src) + " -> " + safe(tgt) + (" ro" if ro else " rw")
            + " is not one of this service's mounts")
    nets = svc.get("networks") or {}
    for name in nets:
        att = nets[name] or {}
        if name not in NETWORKS.get(n, set()):
            err(n, "joins network " + safe(name) + " (not one of its networks)")
        bad = [k for k in att if att[k] and not (k == "ipv4_address" and (n, name) in FIXED_IP)]
        if bad:
            err(n, "network " + safe(name) + " attachment option(s) " + ",".join(sorted(safe(b) for b in bad)))


def check_top(res, project):
    for key in res:
        if key not in ("name", "services", "networks", "volumes", "secrets") and not key.startswith("x-"):
            err("", "top-level '" + safe(key) + "' is not allowed (configs, models, ...)")
    for name, d in (res.get("volumes") or {}).items():
        d = d or {}
        if name not in TOP_VOLS:
            err("", "volume " + safe(name) + " is not one of the stack's volumes")
        if d.get("external") or d.get("driver_opts") or d.get("driver") not in (None, "local") \
                or d.get("name", project + "_" + name) != project + "_" + name \
                or set(d) - {"name", "driver", "labels", "external", "driver_opts"}:
            err("", "volume " + safe(name) + ": external, driver_opts, another driver or name (a host bind in disguise)")
    for name, d in (res.get("networks") or {}).items():
        d = d or {}
        opts = d.get("driver_opts") or {}
        if name not in TOP_NETS:
            err("", "network " + safe(name) + " is not one of the stack's networks")
        if d.get("external") or d.get("driver") not in (None, "bridge") \
                or d.get("name", project + "_" + name) != project + "_" + name \
                or any(k != "com.docker.network.bridge.enable_icc" or str(v) != "false" for k, v in opts.items()) \
                or set(d) - {"name", "driver", "driver_opts", "internal", "ipam", "labels", "external"}:
            err("", "network " + safe(name) + ": external, a driver other than bridge, another name or option")
        if name in INTERNAL_NETS and d.get("internal") is not True:
            err("", "network " + safe(name) + " is not internal")


def env_facts(n, name, svc, su):
    for k, v in env_items(svc):
        if not NAME.match(str(k)):
            err(n, "an environment key that is not a plain NAME")
            continue
        out("ENVKEY", n, k)
        # pg-connection-string lets ?user=/&password= override the userinfo (SA S5E-5, CR #3).
        if k in ("DATABASE_URL", "REDIS_URL") and "?" in v:
            out("URLQUERY", n, k)
        try:
            u = urlsplit(v) if "://" in v else None
            user = u.username if u and u.scheme else None
        except ValueError:
            u, user = None, None
        if u is not None and user is not None:
            shown = "<superuser>" if user == su else (user if user in KNOWN_USERS else "<other>")
            out("URLUSER", n, k, safe(u.scheme), shown)
        if k == "WORKER_ROLE":
            out("ROLE", n, v if re.match(r"^[a-z]{1,32}$", v) else "?")
        if name == "postgres" and k in ("POSTGRES_USER", "POSTGRES_DB"):
            out("PG", k, safe(v))


def facts(res, unres, deploy, project):
    out("PROJECT", safe(res.get("name")))
    check_top(res, project)
    top_secrets = res.get("secrets") or {}
    su = dict(env_items(res["services"].get("postgres") or {})).get("POSTGRES_USER")
    for name, svc in sorted(res["services"].items()):
        n = safe(name)
        out("SVC", n)
        if not isinstance(svc, dict):
            err(n, "not a mapping")
            continue
        out("IMAGE", n, safe(svc.get("image")))
        out("USER", n, safe(svc.get("user")) if svc.get("user") not in (None, "") else "-")
        check_runtime(n, svc, project)
        check_mounts_networks(n, svc, deploy, project)
        if svc.get("profiles"):
            out("PROFILES", n)
        if str(svc.get("restart", "")).strip() == "no":
            out("RESTARTNO", n)
        for s in svc.get("secrets") or []:
            src, target = (s.get("source"), s.get("target")) if isinstance(s, dict) else (s, None)
            d = top_secrets.get(src) if isinstance(top_secrets, dict) else None
            file = d.get("file") if isinstance(d, dict) else None
            out("SECRET", n, safe(src), safe(file) if file else "-", safe(target) if target else "-")
        env_facts(n, name, svc, su)
    for name, svc in sorted(unres["services"].items()):
        n = safe(name)
        for ef in (svc or {}).get("env_file") or []:
            out("ENVFILE", n, safe(ef.get("path") if isinstance(ef, dict) else ef))
        # Without env-file resolution the environment holds only what the compose files (and
        # compose.env through interpolation) put there: a credential URL there is a literal one.
        for k, v in env_items(svc or {}):
            if CRED.match(v):
                out("LITERALCRED", n, k if NAME.match(str(k)) else "?")
    for name, d in sorted((top_secrets or {}).items()):
        if not isinstance(d, dict) or not d.get("file") or set(d) - {"file", "name"}:
            out("SECRETDEF", safe(name), "not-a-file")


if len(sys.argv) != 5:
    err("", "usage: preflight-facts.py <resolved.json> <unresolved.json> <deploy-dir> <project>")
else:
    try:
        RES, UNRES = load(sys.argv[1], "config"), load(sys.argv[2], "config --no-env-resolution")
        if RES is not None and UNRES is not None:
            facts(RES, UNRES, sys.argv[3].rstrip("/"), sys.argv[4])
            out("END")
    except Exception as e:  # pylint: disable=broad-except  # the type only: a message may quote a value
        err("", "preflight-facts.py stopped: " + type(e).__name__ + " (an unexpected rendered shape; CR #7)")
