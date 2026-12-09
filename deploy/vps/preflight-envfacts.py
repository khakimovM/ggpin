"""Repo equality and environment facts of the rendered compose project (P11-S5 round 6). READ-ONLY.

preflight-compose.sh: python3 -I preflight-envfacts.py <resolved.json> <unresolved.json> <repo.json> <deploy-dir> <env-dir>
All three are pipes carrying `docker compose --profile '*' config --format json`: the project as deploy
renders it (env files merged, then without env-file resolution) and <repo.json> = ONLY the repo's own
compose files among the --compose list (compose.prod.yml, backup/compose.backup.yml,
monitor/compose.monitor.yml), without env-file resolution, with the same compose.env.

- SA S5F-2/S5F-3, CR #1/#4/#5: without env files, the project must equal the repo's own render, key by
  key (environment values, tmpfs, ulimits, secret mode/uid/gid, ipam, command, ...): an overlay that
  changes or adds anything is an ERR.
- SA S5F-1, CR #1 (NODE_OPTIONS=--import runs code before the app's boot guard, proven on Node 24):
  every environment NAME a service gets must be one the repo's compose sets for it or one of
  deploy/env/<service>.env.example (api, worker, bankfeed, migrate). Names that steer node, libc, TLS,
  a shell, restic or python (DENY) are never allowed unless the repo's compose itself sets them.
- SA r10 F1/F2 (pins): the pinned values are taken from the RESOLVED render, i.e. as compose itself
  parsed the env files (trailing text after a quote, multi-line quotes and the like cannot hide a
  second value from these checks): bank bot ids against <env-dir>/pins/bank-bots, the four URL hosts
  against the rendered proxy SITE_DOMAIN/ADMIN_DOMAIN/API_DOMAIN, TON limits, LOG_LEVEL, bankfeed
  FULFILLMENT_DRY_RUN. Only "equal / not equal / not allowed" comes out, never a value.
Prints ERR lines (a preflight FAIL), REPOENV/ALLOWENV <svc> <name> (for preflight-access.sh and
preflight-live.sh) and END. NEVER an environment value.
"""

import json
import re
import sys

NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,200}$")
# Keep in step with env_name_denied() in preflight-select.sh.
DENY = re.compile(r"^(NODE_.*|LD_.*|SSL_CERT_.*|OPENSSL_.*|BASH_ENV|ENV|RESTIC_PASSWORD_COMMAND|PYTHON.*|.*_PROXY"
                  r"|PGDATA|POSTGRES_HOST_AUTH_METHOD|POSTGRES_INITDB_.*|GCONV_PATH|LOCALDOMAIN|RES_OPTIONS"
                  r"|HOSTALIASES|SHELLOPTS|PS4|GLIBC_TUNABLES|MALLOC_.*|PERL5OPT)$", re.I)
PRINTABLE = re.compile(r"^(?=.*_)[A-Z][A-Z0-9_]{0,48}$")
ENV_FILE_SERVICES = ("api", "worker", "bankfeed", "migrate")


def denied(k):
    """NODE_ENV, exactly and in upper case (CR r7 #6), is the one NODE_* name that is not denied."""
    return k != "NODE_ENV" and DENY.match(k) is not None


def nm(k):
    """A refused name as it may be printed (SA L-3): a value pasted as a name never is."""
    return k if PRINTABLE.match(k) else "<other name>"


def out(*cols):
    print("\t".join(cols))


def err(svc, msg):
    out("ERR", (svc + ": " if svc else "") + msg)


def shown(name):
    return name if NAME.match(str(name)) else "?"


def load(path):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict) or not isinstance(data.get("services"), dict):
        raise ValueError("no services in the rendered config")
    return data


def env(svc):
    e = (svc or {}).get("environment") or {}
    if isinstance(e, list):
        return dict(tuple((x.split("=", 1) + [""])[:2]) for x in e if isinstance(x, str))
    return {str(k): ("" if v is None else str(v)) for k, v in e.items()} if isinstance(e, dict) else {}


def same(a, b):
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def example_names(deploy, svc):
    """NAME= lines of deploy/env/<svc>.env.example, commented ones (#NAME=) included."""
    names = set()
    with open(deploy + "/env/" + svc + ".env.example", encoding="utf-8") as f:
        for line in f:
            m = re.match(r"^#?([A-Z][A-Z0-9_]*)=", line)  # #NAME= only: a prose comment is no name (CR r8 #6)
            if m:
                names.add(m.group(1))
    return names


def facts(res, unres, repo, deploy):
    # Both renders are compared, so a resolved render that drifts from its unresolved twin is caught too.
    for key in sorted(set(unres) | set(repo) | set(res)):
        if key != "services" and not (same(unres.get(key), repo.get(key)) and same(res.get(key), repo.get(key))):
            err("", "top-level " + shown(key) + " differs from the repo's compose files (an overlay changed it)")
    for name in sorted(set(unres["services"]) | set(res["services"])):
        s, r, n = unres["services"].get(name) or {}, repo["services"].get(name), shown(name)
        rs = res["services"].get(name) or {}
        if r is None:
            err(n, "not defined by the repo's compose files (an overlay added it)")
            continue
        diff = sorted(shown(k) for k in set(s) | set(r) | set(rs) if k != "environment"
                      and not (same(s.get(k), r.get(k)) and (k == "env_file" or same(rs.get(k), r.get(k)))))
        if diff:
            err(n, "differs from the repo's compose files in: " + ",".join(diff))
        se, rep = env(s), env(r)
        for k in sorted(set(se) | set(rep)):
            if k not in rep:
                err(n, "environment " + nm(k) + " is not set by the repo's compose files (an overlay added it)")
            elif se.get(k) != rep[k]:
                err(n, "environment " + nm(k) + " differs from the repo's compose files (value not shown)")
        allowed = set(rep) | (example_names(deploy, name) if name in ENV_FILE_SERVICES else set())
        for k in sorted(rep):
            out("REPOENV", n, k)
        for k in sorted(allowed):
            out("ALLOWENV", n, k)
        for k in sorted(env((res["services"].get(name)) or {})):
            if not NAME.match(k):
                err(n, "an environment key that is not a plain NAME")
            elif denied(k) and k not in rep:
                err(n, "environment " + nm(k) + " is never allowed (it changes how node/libc/TLS/a shell starts)")
            elif k not in allowed:
                err(n, "environment " + nm(k) + " is neither set by the repo's compose nor in deploy/env/"
                    + (name + ".env.example" if name in ENV_FILE_SERVICES else "(no env file for this service)"))


URLS = (("WEB_URL", "SITE_DOMAIN"), ("ADMIN_URL", "ADMIN_DOMAIN"), ("MINI_APP_URL", "SITE_DOMAIN"),
        ("TELEGRAM_WEBHOOK_URL", "API_DOMAIN"))
HOST = re.compile(r"^https://([a-z0-9.-]+)(:443)?(/.*)?$")
DIGITS = re.compile(r"^[0-9]{1,18}$")


def pins(res, env_dir):
    """SA r10: pinned values as compose parsed them (the resolved render). Compared, never printed."""
    sv = {name: env(s) for name, s in res["services"].items()}
    api, proxy, w, b = sv.get("api", {}), sv.get("proxy", {}), sv.get("worker", {}), sv.get("bankfeed")
    for k, dom in URLS:
        m = HOST.match(api[k]) if k in api else None
        if k in api and not (m and proxy.get(dom) and m.group(1) == proxy[dom]):
            err("api", k + " is not https://<" + dom + ">[:443]/... (compared with the rendered proxy " + dom + ")")
    for svc in ("api", "worker", "bankfeed"):
        if sv.get(svc, {}).get("LOG_LEVEL", "info") not in ("info", "warn"):
            err(svc, "LOG_LEVEL is not info or warn (as compose renders it)")
    po, dy = w.get("TON_MAX_PER_ORDER_NANO"), w.get("TON_MAX_DAILY_NANO")
    if (po, dy) != (None, None) and not (DIGITS.match(po or "") and DIGITS.match(dy or "") and int(po) <= int(dy)):
        err("worker", "TON_MAX_PER_ORDER_NANO / TON_MAX_DAILY_NANO: not both digits, or per-order above daily")
    # K7: the API's copy of the per-order TON limit. Any difference sells orders the worker then HOLDs
    # (API higher) or refuses sales the worker would make (API lower); both must be set explicitly.
    ca = api.get("CHECKOUT_MAX_TON_NANO")
    if not (DIGITS.match(ca or "") and int(ca or "0") > 0 and ca == w.get("TON_MAX_PER_ORDER_NANO")):
        err("api", "CHECKOUT_MAX_TON_NANO is not the worker TON_MAX_PER_ORDER_NANO (both set, same positive digits)")
    if b is None:
        return
    if b.get("FULFILLMENT_DRY_RUN", "true") != "true":
        err("bankfeed", "FULFILLMENT_DRY_RUN is not true (this role never sends value)")
    pin = {}
    try:
        with open(env_dir + "/pins/bank-bots", encoding="utf-8") as f:
            for line in f.read().split("\n"):
                m = re.fullmatch(r"([A-Z][A-Z0-9_]*)=('?)([0-9]{5,15})\2", line.strip())
                pin.setdefault(m.group(1) if m else "", []).append(m.group(3) if m else "")
    except (OSError, ValueError):
        err("bankfeed", "the bank bot pin file " + env_dir + "/pins/bank-bots is not readable")
        return
    for k in ("BANK_FEED_HUMO_BOT_ID", "BANK_FEED_UZCARD_BOT_ID"):
        if len(pin.get(k, [])) != 1 or b.get(k) != pin[k][0]:
            err("bankfeed", k + " as compose renders it is not the one 5-15 digit value of the owner's pin")


if len(sys.argv) != 6:
    err("", "usage: preflight-envfacts.py <resolved.json> <unresolved.json> <repo.json> <deploy-dir> <env-dir>")
else:
    try:
        RES = load(sys.argv[1])
        facts(RES, load(sys.argv[2]), load(sys.argv[3]), sys.argv[4].rstrip("/"))
        pins(RES, sys.argv[5].rstrip("/"))
        out("END")
    except Exception as e:  # pylint: disable=broad-except  # the type only: a message may quote a value
        err("", "preflight-envfacts.py stopped: " + type(e).__name__ + " (render failed or an unexpected shape)")
