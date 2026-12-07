# shellcheck shell=bash
# Smoke checks of deploy/deploy.sh and deploy/rollback.sh (P11-S14), sourced after release-lib.sh.

# Run inside the api container: the bot token never reaches the host shell, argv or the log.
READY_JS='fetch("http://127.0.0.1:"+(process.env.API_PORT||5000)+"/api/v1/health/ready",{signal:AbortSignal.timeout(5000)})
.then(async r=>{const j=await r.json();console.log(r.status+" status="+j.status+" db="+j.db+" redis="+j.redis+" worker="+j.worker+" fragment="+j.fragment)})
.catch(e=>{console.log("000 "+e.name);process.exit(1)})'
WEBHOOK_JS='const want=process.env.TELEGRAM_WEBHOOK_URL,since=Number(process.env.SMOKE_SINCE||0);
fetch("https://api.telegram.org/bot"+process.env.TELEGRAM_BOT_TOKEN+"/getWebhookInfo",{signal:AbortSignal.timeout(10000)})
.then(r=>r.json()).then(j=>{if(!j.ok){console.log("getWebhookInfo not ok");process.exit(1)}const w=j.result;
const fresh=Boolean(w.last_error_date&&w.last_error_date>=since);
console.log("url_match="+(w.url===want)+" error_since_start="+fresh+" pending="+w.pending_update_count+" last_error="+(w.last_error_date?new Date(w.last_error_date*1000).toISOString()+" "+String(w.last_error_message||"").slice(0,120):"none"));
process.exit(w.url===want&&!fresh?0:1)},e=>{console.log("getWebhookInfo failed: "+e.name);process.exit(1)})'

# smoke: /health/live through the proxy, /health/ready closed outside, readiness inside the api
# container (db, redis, then the worker heartbeat), and the bot's webhook (getWebhookInfo: the URL
# is ours and Telegram reported no delivery error since the new API started, API_UP_AT).
smoke() {
  local domain port bind code out i
  local -a k=()
  domain=$(env_value API_DOMAIN)
  port=$(env_value PROXY_HTTPS_PORT)
  port=${port:-443}
  bind=$(env_value PROXY_BIND_ADDR)
  case "$bind" in ''|0.0.0.0) bind=127.0.0.1 ;; esac
  [ "$REHEARSAL" = 1 ] && k=(-k)
  code=$(curl -s "${k[@]}" -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$domain:$port:$bind" \
    "https://$domain:$port/api/v1/health/live")
  [ "$code" = 200 ] || { fail "smoke: /health/live through the proxy answered $code"; return 1; }
  log "smoke: /health/live through the proxy 200"
  code=$(curl -s "${k[@]}" -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$domain:$port:$bind" \
    "https://$domain:$port/api/v1/health/ready")
  [ "$code" = 404 ] || { fail "smoke: /health/ready reachable from outside ($code, must be 404)"; return 1; }
  log "smoke: /health/ready closed outside (404)"
  for i in $(seq 1 60); do
    out=$("${C[@]}" exec -T api node -e "$READY_JS" 2>&1)
    case "$out" in "200 status=ok "*) break ;; esac
    sleep 2
  done
  log "smoke: readiness inside api: $out (try $i)"
  case "$out" in
    "200 status=ok "*) ;;
    "200 "*"db=ok redis=ok"*) warn "smoke: db and redis ok, not fully ready after 120 s: $out" ;;
    *) fail "smoke: readiness $out"; return 1 ;;
  esac
  if [ "$REHEARSAL" = 1 ]; then
    log "smoke: getWebhookInfo skipped (rehearsal: no Telegram, no network)"
    return 0
  fi
  for i in $(seq 1 12); do
    out=$("${C[@]}" exec -T -e "SMOKE_SINCE=${API_UP_AT:-0}" api node -e "$WEBHOOK_JS" 2>&1) && {
      log "smoke: getWebhookInfo $out"
      return 0
    }
    sleep 5
  done
  fail "smoke: getWebhookInfo $out"
}
