# shellcheck shell=bash
# Staging guard of deploy/deploy.sh and deploy/rollback.sh (P11-S14, SA H-1, D-1, D-4..D-6, CR #4),
# sourced after release-lib.sh. Staging shares the VPS with production: before anything starts it
# proves staging cannot spend real money, read real bank notifications, speak as the production
# bot or touch production's files. It reads what compose itself will run (`config --format json`,
# env_file inlined), not the raw files. No value is ever printed or written to disk: the rendered
# configs only pass through a pipe into one throw-away container (the release's own api image,
# no network) that compares values by SHA-256; secret files are compared with cmp.

# staging_files_check <staging dir> <production dir>: every file under staging's dir is its own
# (no symlink, no second hard link, realpath inside) and no secret file is production's (compared
# after trimming, as the worker reads it).
trimmed() { sed -z 's/^[[:space:]]*//; s/[[:space:]]*$//' "$1"; }
staging_files_check() {
  local s=$1 p=$2 bad=0 f name base d
  # The env dir and staging's state dir (SA L-B: binds may come from /var/lib/ggpin-staging).
  for d in "$s" "${STAGING_STATE_DIR:-/var/lib/ggpin-staging}"; do
    [ -d "$d" ] || continue
    base=$(realpath -m "$d")
    while IFS= read -r f; do log "FAIL staging: symlink $f"; bad=1; done < <(find "$d" -type l 2>/dev/null)
    while IFS= read -r f; do log "FAIL staging: $f has a second hard link"; bad=1; done < <(find "$d" -type f -links +1 2>/dev/null)
    while IFS= read -r f; do
      case "$(realpath -m "$f")" in "$base"/*) ;; *) log "FAIL staging: $f resolves outside $d"; bad=1 ;; esac
    done < <(find "$d" -mindepth 1 2>/dev/null)
  done
  if [ -d "$p/secrets" ]; then
    for f in "$s"/secrets/*; do
      [ -f "$f" ] || continue
      name=${f##*/}
      if [ -f "$p/secrets/$name" ] && cmp -s <(trimmed "$f") <(trimmed "$p/secrets/$name"); then
        log "FAIL staging: secrets/$name has production's content"; bad=1
      fi
    done
  else
    log "staging: no production secrets directory $p/secrets on this host (nothing to compare)"
  fi
  return $bad
}

# The rendered-config check (stdin: staging JSON, a 0x1e line, production JSON or null).
# shellcheck disable=SC2016 # JavaScript template literals, not shell expansions.
STAGING_JS='
const crypto = require("crypto");
const parts = require("fs").readFileSync(0, "utf8").split("\n\u001e\n");
const out = [], bad = (m) => out.push("FAIL staging: " + m);
let S, P;
try { S = JSON.parse(parts[0]); } catch { console.log("FAIL staging: cannot render the staging compose config"); process.exit(1); }
const warn = [], prodRaw = (parts[1] || "").trim();
// No production compose.env on this host: nothing to compare (WARN). One that exists but does not
// render: FAIL, never skip the comparison (fail closed: CR round 3 #1).
if (prodRaw === "null") { P = null; warn.push("WARN staging: no production compose config on this host: values not compared with production"); }
else { try { P = JSON.parse(prodRaw); } catch { P = null; bad("the production compose config exists but does not render: values cannot be compared"); } }
// --profile * renders every profile only on a compose that knows it; an older one takes * as a
// profile name and drops migrate silently (CR round 3 #2).
if (!(S.services || {}).migrate) bad("the staging render has no migrate service: docker compose too old to render every profile");
const envOf = (c) => { const m = {}; for (const [svc, d] of Object.entries(c.services || {})) {
  const e = d.environment || {}; m[svc] = Array.isArray(e) ? Object.fromEntries(e.map((x) => { const i = x.indexOf("="); return i < 0 ? [x, ""] : [x.slice(0, i), x.slice(i + 1)]; })) : e; } return m; };
const h = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const cred = (v) => { try { const u = new URL(String(v)); return u.username || u.password ? u.username + ":" + u.password : ""; } catch { return ""; } };
// The password alone too: the same password under another user name is still production (SA L-D).
const pw = (v) => { try { return new URL(String(v)).password; } catch { return ""; } };
const secretKey = /(TOKEN|SECRET|PEPPER|PASSWORD|MNEMONIC|COOKIE|SESSION|API_HASH|_KEY)/;
const SE = envOf(S), PE = P ? envOf(P) : {};
const prodVal = new Map(), prodCred = new Set(), prodPw = new Set();
for (const e of Object.values(PE)) for (const [k, v] of Object.entries(e)) {
  if (v === null || v === "") continue;
  if (!prodVal.has(k)) prodVal.set(k, new Set());
  prodVal.get(k).add(h(v));
  const c = cred(v); if (c) prodCred.add(h(c));
  const q = pw(v); if (q) prodPw.add(h(q));
}
for (const [svc, e] of Object.entries(SE)) for (const [k, v] of Object.entries(e)) {
  if (v === null || v === "" || /_FILE$/.test(k)) continue;
  if (secretKey.test(k) && prodVal.get(k)?.has(h(v))) bad(`${svc} ${k} has the production value`);
  const c = cred(v), q = pw(v);
  if ((c && prodCred.has(h(c))) || (q && prodPw.has(h(q)))) bad(`${svc} ${k} carries the production URL credentials`);
}
const first = (E, k) => { for (const e of Object.values(E)) if (e[k]) return String(e[k]); return ""; };
const st = first(SE, "TELEGRAM_BOT_TOKEN"), pt = first(PE, "TELEGRAM_BOT_TOKEN");
if (!st) bad("no TELEGRAM_BOT_TOKEN in the staging services");
else if (pt && st.split(":")[0] === pt.split(":")[0]) bad("TELEGRAM_BOT_TOKEN is the production bot (same bot id)");
const su = first(SE, "TELEGRAM_BOT_USERNAME"), pu = first(PE, "TELEGRAM_BOT_USERNAME");
if (su && pu && su.toLowerCase() === pu.toLowerCase()) bad("TELEGRAM_BOT_USERNAME is the production bot");
const w = SE.worker || {};
if (String(w.FULFILLMENT_DRY_RUN) !== "true") bad("worker FULFILLMENT_DRY_RUN must be true");
if (w.TON_NETWORK !== "testnet" && w.TON_MNEMONIC_ENC) bad("worker TON_NETWORK must be testnet, or TON_MNEMONIC_ENC empty");
const bf = SE.bankfeed || {};
if (bf.BANK_FEED_MODE !== "off") for (const k of ["BANK_FEED_SESSION_ENC", "BANK_FEED_API_HASH", "BANK_FEED_API_ID"])
  if (bf[k]) bad(`bankfeed has ${k} while BANK_FEED_MODE is not off`);
const prodPath = (p) => /^\/(etc\/ggpin|var\/lib\/ggpin)(\/|$)/.test(String(p || ""));
// Bind mounts only from the repo config beside compose.prod.yml or the staging dirs (SA L-2).
// A "." or ".." segment anywhere could step out of an allowed prefix: never accepted (SA L-A).
const dotSeg = (p) => String(p || "").split("/").some((x) => x === "." || x === "..");
const bindOk = (p) => /^\/(opt\/ggpin\/(proxy|postgres|redis|monitor)|etc\/ggpin-staging|var\/lib\/ggpin-staging)\//.test(String(p || "")) && !dotSeg(p);
for (const [svc, d] of Object.entries(S.services || {})) {
  for (const v of d.volumes || []) {
    if (v.type === "bind" && !bindOk(v.source)) bad(`${svc} bind mount ${v.source} is outside the staging allowlist`);
    else if (v.type !== "volume" && v.type !== "bind" && v.type !== "tmpfs") bad(`${svc} has a ${v.type} mount`);
  }
  for (const f of [].concat(d.env_file || [])) { const p = typeof f === "string" ? f : f && f.path; if (prodPath(p) || dotSeg(p)) bad(`${svc} env_file ${p}`); }
}
for (const [n, x] of Object.entries(S.secrets || {})) if (prodPath(x && x.file) || dotSeg(x && x.file)) bad(`secret ${n} reads ${x.file}`);
// Named volumes: compose-owned (name ggpin-staging_*), never a driver_opts bind of a host path.
for (const [n, x] of Object.entries(S.volumes || {})) {
  if (!String((x && x.name) || "").startsWith("ggpin-staging_")) bad(`volume ${n} is not a ggpin-staging_ volume`);
  if (x && x.driver_opts) bad(`volume ${n} has driver_opts`);
}
for (const kind of ["volumes", "networks", "secrets"]) for (const [n, x] of Object.entries(S[kind] || {})) if (x && x.external) bad(`${kind} ${n} is external`);
for (const x of warn) console.log(x);
console.log(out.length ? out.join("\n") : "staging config: own bot and values, dry-run fulfillment, TON testnet or no wallet, bank feed off, no production mount");
process.exit(out.length ? 1 : 0);
'

# json_eval <js>: runs the check in the release's api image (node), no network, read-only, nobody.
JSON_IMAGE=""
json_eval() {
  timeout 60 docker run --rm -i --pull never --network none --read-only --cap-drop ALL --user 65534:65534 \
    --security-opt no-new-privileges --pids-limit 32 --memory 128m --entrypoint node "$JSON_IMAGE" -e "$1"
}
json_image_present() { docker image inspect "$JSON_IMAGE" >/dev/null 2>&1; }

# prod_config <production dir>: production's rendered config on stdout, `null` when there is no
# production compose.env on this host, BROKEN when there is one that does not render (FAIL).
# Errors are dropped (they could quote a value).
prod_config() {
  local p=$1 list f
  local -a pc=(env -i "PATH=$PATH" "HOME=$HOME" "DOCKER_CONFIG=${DOCKER_CONFIG:-$HOME/.docker}" "GGPIN_ENV_DIR=$p" "GGPIN_SECRETS_DIR=$p/secrets"
               docker compose -p ggpin --env-file "$p/compose.env")
  [ -r "$p/compose.env" ] || { echo null; return 0; }
  check_env_lines "$p/compose.env" >/dev/null 2>&1 || { echo BROKEN; return 0; }
  list=$(kv_get "$p/compose.env" COMPOSE_FILE)
  list=${list:-/opt/ggpin/compose.prod.yml}
  local IFS=:
  for f in $list; do pc+=(-f "$f"); done
  "${pc[@]}" --profile '*' config --format json 2>/dev/null || echo BROKEN
}

# staging_preflight <staging dir> <production dir> <manifest>: 0 = safe, 1 = refused (reasons logged).
# Every profile is rendered (--profile '*'): migrate and restore one-offs get the same check (SA L-1).
# Only the check's known line shapes are printed (SA L-5); anything else is dropped as a FAIL.
staging_preflight() {
  local s=$1 p=$2 bad=0 out rc line seen=0
  JSON_IMAGE=$(manifest_get "$3" API_IMAGE)
  json_image_present || { fail "staging check: the release api image is not on this host ($JSON_IMAGE), so it cannot run (nothing changed)"; return 1; }
  staging_files_check "$s" "$p" || bad=1
  out=$( { "${C[@]}" --profile '*' config --format json 2>/dev/null || echo BROKEN; printf '\n\036\n'; prod_config "$p"; } \
    | json_eval "$STAGING_JS"; echo "rc=${PIPESTATUS[1]}" )
  rc=${out##*rc=}
  out=${out%rc=*}
  while IFS= read -r line; do
    case "$line" in
      "") ;;
      *[!A-Za-z0-9\ _./:,\(\)@-]*) log "FAIL staging: unexpected output of the check (dropped)"; bad=1 ;;
      "FAIL staging: "*) log "${line:0:240}"; bad=1 ;;
      "WARN staging: "*) warn "${line#WARN }" ;;
      "staging config: "*) log "$line"; seen=1 ;;
      *) log "FAIL staging: unexpected output of the check (dropped)"; bad=1 ;;
    esac
  done <<< "$out"
  # rc 0 alone is not a pass: the check must have said it passed (an empty run proves nothing; SA L-2).
  [ "$seen" = 1 ] || [ "$bad" = 1 ] || { log "FAIL staging: the check gave no verdict line"; bad=1; }
  [ "$rc" = 0 ] || bad=1
  [ "$bad" = 0 ] || { fail "staging preflight refused (nothing changed)"; return 1; }
  log "staging preflight passed"
}
