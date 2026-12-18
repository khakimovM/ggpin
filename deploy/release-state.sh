# shellcheck shell=bash
# Switching, the running state, pending.env and the preflight of deploy/deploy.sh and
# deploy/rollback.sh (P11-S14), sourced after release-lib.sh.
#
# What runs NOW is read from the containers (image id per service), never from compose.env: a run
# that died half way leaves compose.env, pending.env and the containers out of step (CR #1-#3).

SERVICES="api web admin proxy worker bankfeed"
svc_key() {
  case "$1" in
    api) echo API_IMAGE ;; web) echo WEB_IMAGE ;; admin) echo ADMIN_IMAGE ;; proxy) echo PROXY_IMAGE ;;
    worker|bankfeed) echo WORKER_IMAGE ;;
  esac
}
image_id() { docker image inspect -f '{{.Id}}' "$1" 2>/dev/null; }
running_id() {
  local cid
  cid=$("${C[@]}" ps -q "$1" 2>/dev/null | head -n 1)
  [ -n "$cid" ] && docker inspect -f '{{.Image}}' "$cid" 2>/dev/null
}

# running_report <target manifest> [other manifests...]: sets RUNNING ("running: <release> for
# api,web; <release> for worker; none for bankfeed"), naming each service's release by the first
# of the other manifests (the recorded ones), then the target, whose image it runs. Returns 0 only
# when EVERY service runs the target's image.
RUNNING=""
running_report() {
  local target=$1 svc id want rel m all=0 groups=""
  shift
  local -A by=()
  for svc in $SERVICES; do
    id=$(running_id "$svc")
    want=$(image_id "$(manifest_get "$target" "$(svc_key "$svc")")")
    if [ -z "$id" ]; then rel=none
    else
      rel=other
      for m in "$@" "$target"; do
        [ -r "$m" ] || continue
        if [ "$id" = "$(image_id "$(manifest_get "$m" "$(svc_key "$svc")")")" ]; then
          rel=$(manifest_get "$m" GGPIN_RELEASE | cut -c1-12); break
        fi
      done
    fi
    { [ -n "$id" ] && [ "$id" = "$want" ]; } || all=1
    by[$rel]="${by[$rel]:+${by[$rel]},}$svc"
  done
  for rel in "${!by[@]}"; do groups="$groups; $rel for ${by[$rel]}"; done
  # shellcheck disable=SC2034 # read by deploy.sh / rollback.sh
  RUNNING="running: ${groups#; }"
  return $all
}

# Markers in the state directory. pending.env: a deploy changed compose.env and may have switched
# containers; written BEFORE compose.env changes (deploy step 3). rollback.env: the same for a
# rollback (written before its step 2); it names the release the owner is escaping TO, so later
# runs treat it as the way back. An earlier marker is kept as <name>.prev until the run passes
# the point of no return, so every refusal or signal before that puts both files back.
declare -A MK_SET=() MK_PREV=()
marker_begin() { # <pending|rollback> <manifest>
  local n=$1
  if [ -f "$STATE_DIR/$n.env" ]; then cp -p "$STATE_DIR/$n.env" "$STATE_DIR/$n.prev" || return 1; MK_PREV[$n]=1
  else rm -f "$STATE_DIR/$n.prev"; MK_PREV[$n]=0; fi
  copy_manifest "$2" "$STATE_DIR/$n.env" && MK_SET[$n]=1
}
marker_undo() { # <name>
  local n=$1
  [ "${MK_SET[$n]:-0}" = 1 ] || return 0
  if [ "${MK_PREV[$n]}" = 1 ]; then mv -f "$STATE_DIR/$n.prev" "$STATE_DIR/$n.env"
  else rm -f "$STATE_DIR/$n.env" "$STATE_DIR/$n.prev"; fi
  MK_SET[$n]=0
  log "$n.env restored to its state before this run"
}
marker_commit() { rm -f "$STATE_DIR/$1.prev"; MK_SET[$1]=0; }
# last_action: the action of the last history.log line (deploy, rollback, repair, ...).
last_action() { [ -f "$STATE_DIR/history.log" ] && tail -n 1 "$STATE_DIR/history.log" | awk '{ print $2 }'; }

# run_prod_preflight: deploy/vps/preflight.sh (S5) with one absolute --compose per
# file of COMPOSE_FILE, in that order (compose.prod.yml first, then the overlays; SA I-6). A
# relative entry is taken relative to the deploy directory.
run_prod_preflight() {
  local -a args=()
  local i f
  for ((i = 1; i < ${#COMPOSE_ARGS[@]}; i += 2)); do
    f=${COMPOSE_ARGS[i]}
    case "$f" in /*) ;; *) f=$DEPLOY_DIR/$f ;; esac
    args+=(--compose "$(realpath -m "$f")")
  done
  bash "$DEPLOY_DIR/vps/preflight.sh" --project "$PROJECT" --env-dir "$ENV_DIR" --secrets-dir "$ENV_DIR/secrets" "${args[@]}"
}
# run_preflight <manifest>: after compose.env names the new images, before anything starts; the
# same check for deploy and rollback (SA D-2). Rehearsal: GGPIN_PREFLIGHT (a stub) or skipped.
run_preflight() {
  if [ "$REHEARSAL" = 1 ]; then
    if [ -n "${GGPIN_PREFLIGHT:-}" ]; then
      "$GGPIN_PREFLIGHT" --project "$PROJECT" || { fail "preflight refused (rehearsal stub)"; return 1; }
    else
      log "preflight skipped (rehearsal)"
    fi
  elif [ "$PROJECT" = ggpin ]; then
    run_prod_preflight || { fail "preflight.sh refused"; return 1; }
  else
    staging_preflight "$ENV_DIR" /etc/ggpin "$1"
  fi
}

# wait_healthy <service> <seconds>: the service's container reports healthy (or running, if its
# image has no HEALTHCHECK).
wait_healthy() {
  local svc=$1 limit=$2 cid state i
  for i in $(seq 1 "$limit"); do
    cid=$("${C[@]}" ps -q "$svc" 2>/dev/null | head -n 1)
    if [ -n "$cid" ]; then
      state=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid")
      case "$state" in
        healthy|running) log "$svc $state after ${i}s"; return 0 ;;
        unhealthy|exited|dead) fail "$svc is $state"; return 1 ;;
      esac
    fi
    sleep 1
  done
  fail "$svc not healthy after ${limit}s"
}

# switch_apps: api, then web + admin, then the proxy; each must be healthy before the next.
switch_apps() {
  "${C[@]}" up -d --no-deps api || return 1
  wait_healthy api 180 || return 1
  "${C[@]}" up -d --no-deps web admin || return 1
  wait_healthy web 180 || return 1
  wait_healthy admin 60 || warn "admin not healthy (the admin name answers 502; store and API unaffected)"
  "${C[@]}" up -d --no-deps proxy || return 1
  wait_healthy proxy 120
}

# switch_workers: fulfillment worker, then bankfeed, LAST (docs/05 runbook 13). Each old container
# is stopped first with its compose stop_grace_period, so in-flight work reaches a safe state;
# exit 143 (SIGTERM) and 0 are normal, 137 means it was killed at the end of the grace period.
switch_workers() {
  local svc cid code
  for svc in worker bankfeed; do
    cid=$("${C[@]}" ps -q "$svc" 2>/dev/null | head -n 1)
    if [ -n "$cid" ]; then
      "${C[@]}" stop "$svc" || return 1
      code=$(docker inspect -f '{{.State.ExitCode}}' "$cid")
      case "$code" in
        0|143) log "$svc stopped, exit $code (normal)" ;;
        *) warn "$svc exited $code on stop (137 = killed after the grace period): check NEEDS_REVIEW" ;;
      esac
    fi
    "${C[@]}" up -d --no-deps "$svc" || return 1
    wait_healthy "$svc" 180 || return 1
  done
}

# record_release <manifest> <action>: the manifest becomes current.env, the markers go, one history
# line. previous.env is "where a default rollback goes", so only a deploy (or a repair that finishes
# one) moves it: to the target of an unfinished rollback if there is one, else to the old current.
# A rollback or repair leaves it: after O -> P the release just escaped (O) must never become the
# next default target (CR #1). Refused unless EVERY service runs this manifest's images (CR #5).
record_release() {
  local file=$1 action=$2
  running_report "$file" || { fail "refusing to record $action: not every service runs this release ($RUNNING)"; return 1; }
  case "$action" in
    deploy|repair-deploy)
      if [ -f "$STATE_DIR/rollback.env" ]; then copy_manifest "$STATE_DIR/rollback.env" "$STATE_DIR/previous.env" || return 1
      elif [ -f "$STATE_DIR/current.env" ] && ! cmp -s "$STATE_DIR/current.env" "$file"; then
        copy_manifest "$STATE_DIR/current.env" "$STATE_DIR/previous.env" || return 1
      fi ;;
  esac
  copy_manifest "$file" "$STATE_DIR/current.env" || return 1
  rm -f "$STATE_DIR/pending.env" "$STATE_DIR/pending.prev" "$STATE_DIR/rollback.env" "$STATE_DIR/rollback.prev"
  printf '%s %s %s %s by=%s warnings=%s\n' "$(date -u +%FT%TZ)" "$action" \
    "$(manifest_get "$file" GGPIN_RELEASE)" "$(manifest_get "$file" GGPIN_RELEASE_ENV)" \
    "${SUDO_USER:-$(id -un)}" "$WARNINGS" >> "$STATE_DIR/history.log"
}

# backup_image_check <manifest> <pull 0|1>: the optional BACKUP_IMAGE line (release-lib.sh). Pulled
# and checked like the six (revision label = the release), never switched: the running backup keeps
# compose.env's BACKUP_IMAGE until the owner switches it outside the backup window
# (deploy/vps/README-5.md). A WARN when compose.env names a backup image of other content
# (uz.ggpin.source-tree differs or is unknown, e.g. the old local build), so the owner sees it.
backup_image_check() {
  local file=$1 pull=$2 ref sha rev cur tnew tcur
  ref=$(manifest_get "$file" BACKUP_IMAGE)
  if [ -z "$ref" ]; then log "manifest has no BACKUP_IMAGE (older release): backup image not checked"; return 0; fi
  if [ "$ENV_NAME" = staging ]; then log "staging has no backup service: BACKUP_IMAGE not pulled"; return 0; fi
  sha=$(manifest_get "$file" GGPIN_RELEASE)
  if [ "$pull" = 1 ]; then docker pull -q "$ref" >/dev/null || { fail "pull $ref"; return 1; }; fi
  if ! docker image inspect "$ref" >/dev/null 2>&1; then
    if [ "$REHEARSAL" = 1 ]; then warn "rehearsal: BACKUP_IMAGE not on this host: $ref"; return 0; fi
    fail "BACKUP_IMAGE not on this host: $ref"; return 1
  fi
  rev=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$ref")
  if [ "$rev" != "$sha" ]; then
    if [ "$REHEARSAL" = 1 ]; then warn "rehearsal: BACKUP_IMAGE revision label '$rev' != $sha"
    else fail "BACKUP_IMAGE was built from '$rev', not from release $sha"; return 1; fi
  fi
  cur=$(env_value BACKUP_IMAGE)
  if [ "$cur" = "$ref" ]; then log "backup runs this release's backup image"; return 0; fi
  tnew=$(docker image inspect -f '{{index .Config.Labels "uz.ggpin.source-tree"}}' "$ref" 2>/dev/null)
  tcur=$(docker image inspect -f '{{index .Config.Labels "uz.ggpin.source-tree"}}' "$cur" 2>/dev/null)
  if [ -n "$tnew" ] && [ "$tnew" = "$tcur" ]; then
    log "backup image: same deploy/backup content (tree ${tnew:0:12}) as compose.env's; not switched (not needed)"
  else
    warn "compose.env BACKUP_IMAGE ('${cur:-unset}') is not this release's backup content (tree ${tnew:-?} vs ${tcur:-unknown}); deploy never switches the backup: deploy/vps/README-5.md"
  fi
}
