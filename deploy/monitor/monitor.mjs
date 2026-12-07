// ggpin ops monitor (P11-S8 [A], D-73 (9)): host-level checks delivered by a separate "ops" bot,
// plus a ping to the external dead-man so a dead VPS is noticed too. One process, no dependencies.
//   node monitor.mjs          loop forever (the container's command)
//   node monitor.mjs --once   one round, print the problems, send nothing (preflight/debug)
//   node monitor.mjs --test   send one test message to every OPS_CHAT_IDS recipient, exit 1 if any fails
// Alerts fire when a problem appears, repeat every MONITOR_REPEAT_SEC while it lasts, and a
// "resolved" message follows when it is gone. State survives restarts (MONITOR_STATE_FILE).
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import {
  checkBackups,
  checkContainers,
  checkDisk,
  checkMemory,
  checkRedisMemory,
  readHostState,
  tlsDaysLeft,
} from './checks.mjs';
import { format, pingDeadman, readSecret, sendTelegram } from './notify.mjs';

const env = process.env;
const num = (name, def) => {
  const v = env[name] === undefined || env[name] === '' ? def : Number(env[name]);
  if (!Number.isFinite(v)) throw new Error(`${name} must be a number`);
  return v;
};
const list = (name, def = '') =>
  (env[name] ?? def)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const cfg = {
  label: env.MONITOR_LABEL || 'host',
  interval: num('MONITOR_INTERVAL_SEC', 60),
  repeat: num('MONITOR_REPEAT_SEC', 6 * 3600),
  stateFile: env.MONITOR_STATE_FILE || '/monitor-state/state.json',
  apiBase: env.OPS_TELEGRAM_API || 'https://api.telegram.org',
  tokenFile: env.OPS_BOT_TOKEN_FILE || '/run/secrets/ops_bot_token',
  chatIds: list('OPS_CHAT_IDS'),
  deadmanFile: env.DEADMAN_HOST_URL_FILE || '/run/secrets/deadman_host_url',
  deadmanEvery: num('DEADMAN_EVERY_SEC', 300),
  diskPaths: list('DISK_PATHS', '/host-state'),
  diskWarn: num('DISK_WARN_PCT', 80),
  diskCrit: num('DISK_CRIT_PCT', 90),
  memMinAvail: num('MEM_MIN_AVAILABLE_PCT', 10),
  hostStateFile: env.HOST_STATE_FILE || '/host-state/containers.tsv',
  hostStateStale: num('HOST_STATE_STALE_SEC', 180),
  expected: list('EXPECTED_SERVICES', 'proxy,api,web,admin,worker,bankfeed,postgres,redis,backup'),
  loopCount: num('RESTART_LOOP_COUNT', 3),
  loopWindow: num('RESTART_LOOP_WINDOW_SEC', 900),
  redisService: env.REDIS_SERVICE || 'redis',
  redisMax: num('REDIS_MAXMEMORY_BYTES', 268435456),
  redisWarn: num('REDIS_WARN_PCT', 80),
  tlsHosts: list('TLS_HOSTS'),
  tlsConnect: env.TLS_CONNECT_HOST || '',
  tlsMinDays: num('TLS_MIN_DAYS', 14),
  tlsEvery: num('TLS_EVERY_SEC', 6 * 3600),
  backupDir: env.BACKUP_STATE_DIR || '/backup-state',
  backupMaxAge: {
    dump: num('BACKUP_DUMP_MAX_AGE_SEC', 26 * 3600),
    base: num('BACKUP_BASE_MAX_AGE_SEC', 26 * 3600),
    redis: num('BACKUP_REDIS_MAX_AGE_SEC', 26 * 3600),
    wal: num('BACKUP_WAL_MAX_AGE_SEC', 15 * 60),
    archiver: num('BACKUP_ARCHIVER_MAX_AGE_SEC', 15 * 60),
    // Sunday forget/prune/check (backup-loop.sh) and a repository that does not open at start:
    // an error is crit at once; a success older than a week plus a day is stale (code review D-3).
    // A constant, not an env setting (no new variable without the owner).
    repo: 8 * 86400,
  },
};
const messages = JSON.parse(readFileSync(new URL('./messages.uz.json', import.meta.url), 'utf8'));
const now = () => Math.floor(Date.now() / 1000);

function loadState() {
  try {
    return JSON.parse(readFileSync(cfg.stateFile, 'utf8'));
  } catch {
    return { startedAt: now(), active: {}, restarts: {}, tls: {}, tlsAt: 0, deadmanAt: 0 };
  }
}
function saveState(state) {
  const tmp = `${cfg.stateFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, cfg.stateFile);
}

/** The text of a problem: kind names are translated, everything else goes in as given. */
function problemText(p) {
  const params = { ...p.params };
  if (params.kind) params.kind = messages[`kind.${params.kind}`] ?? params.kind;
  return format(messages, p.msg, params);
}

async function collect(state) {
  const t = now();
  const problems = [];
  const guard = (key, fn) => {
    try {
      problems.push(...fn());
    } catch (e) {
      // A check that crashes is itself a problem (e.g. an unreadable state file).
      problems.push({
        key: `check:${key}`,
        severity: 'crit',
        msg: 'checkFailed',
        params: { check: key, error: e.code ?? 'error' },
      });
    }
  };
  guard('disk', () => checkDisk(cfg.diskPaths, cfg.diskWarn, cfg.diskCrit));
  guard('mem', () => checkMemory(cfg.memMinAvail));
  let hs = { at: 0, containers: new Map() };
  try {
    hs = readHostState(cfg.hostStateFile);
  } catch {
    /* reported as a stale host state below */
  }
  guard('containers', () =>
    checkContainers(hs, cfg.expected, state.restarts, t, {
      staleSec: cfg.hostStateStale,
      loopCount: cfg.loopCount,
      loopWindowSec: cfg.loopWindow,
    }),
  );
  guard('redis', () => checkRedisMemory(hs, cfg.redisService, cfg.redisMax, cfg.redisWarn));
  guard('backup', () => checkBackups(cfg.backupDir, cfg.backupMaxAge, t, state.startedAt));

  // TLS: every TLS_EVERY_SEC; the last result is kept between rounds. One failed handshake is
  // retried next round before it counts (a single network blip is not an alert).
  if (cfg.tlsHosts.length && t - (state.tlsAt ?? 0) >= cfg.tlsEvery) {
    for (const host of cfg.tlsHosts) {
      const prev = state.tls[host] ?? {};
      try {
        state.tls[host] = { days: await tlsDaysLeft(host, cfg.tlsConnect || host), fails: 0 };
      } catch (e) {
        state.tls[host] = { ...prev, fails: (prev.fails ?? 0) + 1, error: e.code ?? e.message };
      }
    }
    const anyFail = Object.values(state.tls).some((r) => r.fails > 0);
    state.tlsAt = anyFail ? t - cfg.tlsEvery + cfg.interval * 5 : t;
  }
  for (const host of cfg.tlsHosts) {
    const r = state.tls[host];
    if (!r) continue;
    if (r.fails >= 2) {
      problems.push({
        key: `tls:${host}`,
        severity: 'crit',
        msg: 'tlsError',
        params: { host, error: String(r.error).slice(0, 60) },
      });
    } else if (typeof r.days === 'number' && r.days < cfg.tlsMinDays) {
      problems.push({
        key: `tls:${host}`,
        severity: r.days < 3 ? 'crit' : 'warn',
        msg: 'tls',
        params: { host, days: r.days, limit: cfg.tlsMinDays },
      });
    }
  }
  return problems;
}

// Per-recipient outbox (persisted): a state change is decided once and queued for EVERY chat; a
// message leaves the queue only when that chat got it. One unreachable chat neither blocks the others
// nor makes them receive the same message again (D-53 (7)).
const OUTBOX_MAX = 300;
function enqueue(state, text) {
  for (const chat of cfg.chatIds) state.outbox.push({ chat, text, at: now() });
  if (state.outbox.length > OUTBOX_MAX) state.outbox.splice(0, state.outbox.length - OUTBOX_MAX);
}
async function flush(state, token) {
  const left = [];
  const down = new Set();
  for (const m of state.outbox) {
    // A chat that just failed is skipped for the rest of this round (order per chat is kept).
    if (down.has(m.chat)) {
      left.push(m);
      continue;
    }
    const failed = await sendTelegram({
      apiBase: cfg.apiBase,
      token,
      chatIds: [m.chat],
      text: m.text,
    });
    if (failed.length) {
      down.add(m.chat);
      left.push(m);
    }
  }
  state.outbox = left;
}

async function round(state, token, deadmanUrl) {
  const t = now();
  state.outbox ??= [];
  const problems = await collect(state);
  const seen = new Set();
  for (const p of problems) {
    seen.add(p.key);
    const text = problemText(p);
    const prev = state.active[p.key];
    const params = { severity: messages[`severity.${p.severity}`], label: cfg.label, text };
    if (!prev || prev.severity !== p.severity) {
      enqueue(state, format(messages, 'firing', params));
      state.active[p.key] = { severity: p.severity, since: prev?.since ?? t, sentAt: t, text };
    } else if (t - prev.sentAt >= cfg.repeat) {
      enqueue(state, format(messages, 'repeat', params));
      prev.sentAt = t;
      prev.text = text;
    }
  }
  for (const [key, prev] of Object.entries(state.active)) {
    if (seen.has(key)) continue;
    enqueue(state, format(messages, 'resolved', { label: cfg.label, text: prev.text }));
    delete state.active[key];
  }
  await flush(state, token);
  // Dead-man: "alive" while the loop runs; /fail while a critical problem is open, so the external
  // service also warns when the ops bot itself cannot deliver.
  if (deadmanUrl && t - (state.deadmanAt ?? 0) >= cfg.deadmanEvery) {
    // ...and while a message has waited over 10 min for some chat (the ops bot cannot deliver).
    const stuck = state.outbox.some((m) => t - (m.at ?? t) > 600);
    const crit = stuck || Object.values(state.active).some((a) => a.severity === 'crit');
    if (await pingDeadman(deadmanUrl, crit ? '/fail' : '')) state.deadmanAt = t;
  }
  saveState(state);
  return problems;
}

async function main() {
  const mode = process.argv[2] ?? '';
  const token = readSecret(cfg.tokenFile);
  if (mode === '--once') {
    const problems = await collect(loadState());
    for (const p of problems) console.log(`${p.severity}\t${p.key}\t${problemText(p)}`);
    console.log(`[monitor] ${problems.length} problem(s)`);
    return;
  }
  if (!cfg.chatIds.length || cfg.chatIds.some((id) => !/^-?\d{1,20}$/.test(id))) {
    throw new Error('OPS_CHAT_IDS must be a comma-separated list of numeric Telegram chat ids');
  }
  if (mode === '--test') {
    const failed = await sendTelegram({
      apiBase: cfg.apiBase,
      token,
      chatIds: cfg.chatIds,
      text: format(messages, 'test', { label: cfg.label }),
    });
    console.log(
      `[monitor] test message: ${cfg.chatIds.length - failed.length}/${cfg.chatIds.length} delivered${failed.length ? `, failed: ${failed.join(',')}` : ''}`,
    );
    process.exitCode = failed.length ? 1 : 0;
    return;
  }
  if (!token) throw new Error('ops bot token file missing or empty (OPS_BOT_TOKEN_FILE)');
  const deadmanUrl = readSecret(cfg.deadmanFile);
  const state = loadState();
  state.startedAt ??= now();
  let stop = false;
  for (const sig of ['SIGTERM', 'SIGINT'])
    process.on(sig, () => {
      stop = true;
    });
  const first = await round(state, token, deadmanUrl);
  enqueue(state, format(messages, 'started', { label: cfg.label, count: first.length }));
  await flush(state, token);
  saveState(state);
  console.log(
    `[monitor] started: ${cfg.chatIds.length} recipient(s), every ${cfg.interval}s, dead-man ${deadmanUrl ? 'on' : 'off'}`,
  );
  while (!stop) {
    for (let i = 0; i < cfg.interval && !stop; i++) await new Promise((r) => setTimeout(r, 1000));
    if (stop) break;
    try {
      await round(state, token, deadmanUrl);
    } catch (e) {
      console.error(`[monitor] round failed: ${e?.code ?? e?.message ?? 'error'}`);
    }
  }
  console.log('[monitor] stopped');
}

main().catch((e) => {
  console.error(`[monitor] fatal: ${e?.message ?? e}`);
  process.exit(1);
});
