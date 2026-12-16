# shellcheck shell=bash
# Sourced by preflight.sh after preflight-access.sh (not run on its own). READ-ONLY. The worker
# image label (D-76 (6)) and, of every RUNNING ggpin container, the secret NAMES it sees (F-5), its
# WORKER_ROLE and its image digest; never a secret's content. The static compose verdicts are in
# preflight-compose.sh (CF_WORKER_IMAGE). Uses preflight-select.sh (GGPIN_CONTAINERS, secret_host_file,
# is_secret_host_file, expected_secrets, words).

# The label the worker image carries since the WORKER_ROLE code (apps/worker/Dockerfile): an image
# without it cannot read WORKER_ROLE and would start EVERYTHING in both containers.
ROLE_LABEL=uz.ggpin.worker-roles
role_label_ok() { case ",$1," in *,fulfillment,*) case ",$1," in *,bankfeed,*) return 0 ;; esac ;; esac; return 1; }
# ---------------------------------------------------------------------------------------------
section "Rendered worker image supports WORKER_ROLE (label $ROLE_LABEL)"
# The deploy order is pull, then preflight (deploy/COMPOSE.md): an image that is not on the host is
# a FAIL, a WARN only with --before-pull (a fresh host before its first pull).
if [ -r "$ENV_DIR/compose.env" ] && have docker; then
  # The image compose really runs for worker and bankfeed (preflight-compose.sh), not a compose.env line.
  wimg=${CF_WORKER_IMAGE:-}
  if [ -z "$wimg" ] && [ "${PRE_ENV:-0}" = 1 ]; then warn "no rendered worker image yet (--before-pull, no env file): label checked after README-3"
  elif [ -z "$wimg" ]; then fail "no rendered worker image (compose config failed above, or worker and bankfeed differ)"
  elif ! docker image inspect "$wimg" >/dev/null 2>&1; then
    if [ "$BEFORE_PULL" -eq 1 ]; then warn "WORKER_IMAGE is not on this host yet (--before-pull): label not checked"
    else fail "WORKER_IMAGE is not on this host: run pull first, then preflight (--before-pull only on a fresh host)"; fi
  else
    lbl=$(docker image inspect -f "{{index .Config.Labels \"$ROLE_LABEL\"}}" "$wimg" 2>/dev/null)
    if role_label_ok "$lbl"; then pass "WORKER_IMAGE has $ROLE_LABEL=$lbl"
    else fail "WORKER_IMAGE has no $ROLE_LABEL (a pre-D-76 image: it would ignore WORKER_ROLE and run every module)"; fi
  fi
elif [ "$BEFORE_PULL" -eq 1 ]; then
  warn "$ENV_DIR/compose.env missing or no docker (--before-pull): the worker image label not checked"
else
  fail "$ENV_DIR/compose.env missing or no docker: the worker image label not checked"
fi

# ---------------------------------------------------------------------------------------------
section "Running ggpin containers: secret names under /run/secrets and worker roles (F-5, SA B-3, D-76)"
# Names from the mounts (target AND host file), nothing is read inside a container. Of the
# environment only the WORKER_ROLE entry is extracted, by the template itself (CR #3, SA B-4).
if have docker; then
  while read -r cname svc; do
    [ -n "$cname" ] || continue
    got=""
    while IFS='|' read -r dest src; do
      [ -n "$dest" ] || continue
      base=${src##*/}
      case "$dest" in
        /run/secrets/*)
          n=${dest#/run/secrets/}; got="$got $n"
          [ "$base" = "$(secret_host_file "$n")" ] || secret_unset_ok "$n" "$src" || fail "$cname ($svc): /run/secrets/$n comes from host file '$base', expected '$(secret_host_file "$n")'" ;;
        *) is_secret_host_file "$base" && fail "$cname ($svc): secret file $base is mounted at $dest, not under /run/secrets" ;;
      esac
    done <<EOF2
$(docker inspect -f '{{range .Mounts}}{{.Destination}}|{{.Source}}{{println}}{{end}}' "$cname" 2>/dev/null)
EOF2
    got=$(printf '%s' "$got" | words)
    # The image the container really runs: a digest reference, never a tag (D-73 (5), SA S5D-1).
    cimg=$(docker inspect -f '{{.Config.Image}}' "$cname" 2>/dev/null)
    case "$cimg" in *@sha256:????????????????????????????????????????????????????????????????) ;; *) fail "$cname ($svc) runs image '${cimg:-unknown}', not pinned by @sha256" ;; esac
    want=$(expected_secrets "$svc")
    if [ "$got" = "$want" ] || secret_names_old_ok "$got" "$svc"; then pass "$cname ($svc) sees secrets: ${got:-none}"
    else fail "$cname ($svc) sees secrets '${got:-none}', expected '${want:-none}'"; fi
    case "$svc" in worker) wantrole=fulfillment ;; bankfeed) wantrole=bankfeed ;; *) continue ;; esac
    role=$(docker inspect -f '{{range .Config.Env}}{{if eq (index (split . "=") 0) "WORKER_ROLE"}}{{println .}}{{end}}{{end}}' "$cname" 2>/dev/null | sed -n 's/^WORKER_ROLE=//p' | tail -n 1)
    lbl=$(docker inspect -f "{{index .Config.Labels \"$ROLE_LABEL\"}}" "$cname" 2>/dev/null)
    if [ "$role" != "$wantrole" ]; then fail "$cname ($svc) runs with WORKER_ROLE='${role:-unset}', expected $wantrole"
    elif ! role_label_ok "$lbl"; then fail "$cname ($svc) runs a pre-D-76 image (no $ROLE_LABEL): recreate it with the current WORKER_IMAGE"
    else pass "$cname ($svc) WORKER_ROLE=$role, image $ROLE_LABEL=$lbl"; fi
  done <<EOF
$GGPIN_CONTAINERS
EOF
fi

# SA L-1: a worker that is not plainly dry-run (worker.env lacks a clean =true line) with the tonapi
# placeholder is a FAIL.
# shellcheck source-path=SCRIPTDIR source=preflight-witness.sh
. "$HERE/preflight-witness.sh"
