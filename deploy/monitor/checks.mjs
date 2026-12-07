// Host checks of the ggpin ops monitor (P11-S8 [A]). Each check returns the problems it sees as
// { key, severity: 'warn' | 'crit', msg, params }; monitor.mjs turns their appearance and
// disappearance into ops-bot messages. Pure Node 24 (no dependencies): fs, tls.
// Application alerts (workerDown, queueStuck, bank-feed, fulfillment) live in the apps and go to
// the owners through the main bot; nothing here duplicates them.
import { readFileSync, statfsSync } from 'node:fs';
import { connect } from 'node:tls';

const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
const mb = (bytes) => Math.round(bytes / 1048576);

/** Disk usage of every configured path (each path stands for its filesystem). */
export function checkDisk(paths, warnPct, critPct) {
  const out = [];
  for (const path of paths) {
    let s;
    try {
      s = statfsSync(path);
    } catch {
      out.push({ key: `disk:${path}`, severity: 'crit', msg: 'diskUnreadable', params: { path } });
      continue;
    }
    // Like df: used / (used + available to unprivileged users).
    const used = (s.blocks - s.bfree) * s.bsize;
    const avail = s.bavail * s.bsize;
    const p = pct(used, used + avail);
    if (p >= warnPct) {
      out.push({
        key: `disk:${path}`,
        severity: p >= critPct ? 'crit' : 'warn',
        msg: 'disk',
        params: {
          path,
          pct: p,
          limit: warnPct,
          freeGb: Math.round((avail / 1073741824) * 10) / 10,
        },
      });
    }
  }
  return out;
}

/** Host memory from /proc/meminfo (not namespaced: the container sees the host's numbers). */
export function checkMemory(minAvailPct, meminfoPath = '/proc/meminfo') {
  const kv = {};
  for (const line of readFileSync(meminfoPath, 'utf8').split('\n')) {
    const m = /^(\w+):\s+(\d+) kB/.exec(line);
    if (m) kv[m[1]] = Number(m[2]) * 1024;
  }
  const total = kv.MemTotal ?? 0;
  const avail = kv.MemAvailable ?? 0;
  const p = pct(avail, total);
  if (total > 0 && p < minAvailPct) {
    return [
      {
        key: 'mem',
        severity: p < minAvailPct / 2 ? 'crit' : 'warn',
        msg: 'mem',
        params: { availPct: p, availMb: mb(avail), totalMb: mb(total), limit: minAvailPct },
      },
    ];
  }
  return [];
}

/**
 * containers.tsv written by the host timer (host/ggpin-hoststate.sh), one line per container:
 * service, status, health, restartCount, oomKilled, exitCode, memBytes (or -). First line "# at <epoch>";
 * a line "# restore-quarantine" while the restore quarantine marker exists (backup/DISASTER.md).
 */
export function readHostState(file) {
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n').filter(Boolean);
  const at = Number(/^# at (\d+)$/.exec(lines[0] ?? '')?.[1] ?? 0);
  const containers = new Map();
  const quarantine = lines.includes('# restore-quarantine');
  for (const line of lines.slice(1)) {
    if (line.startsWith('#')) continue;
    const [service, status, health, restarts, oom, exit, mem] = line.split('\t');
    if (!service) continue;
    containers.set(service, {
      status,
      health,
      restarts: Number(restarts),
      oom: oom === 'true',
      exit: Number(exit),
      memBytes: mem && mem !== '-' ? Number(mem) : null,
    });
  }
  return { at, containers, quarantine };
}

/**
 * Containers: missing, not running, unhealthy, OOM-killed, restart loops (restart count up by
 * `loopCount` within `loopWindowSec`; a recreated container restarts its count, history resets).
 * `history` is the persisted { [service]: [[epoch, restarts], ...] } and is updated in place.
 */
export function checkContainers(hs, expected, history, nowSec, opts) {
  const out = [];
  const age = nowSec - hs.at;
  if (!hs.at || age > opts.staleSec) {
    out.push({
      key: 'hoststate',
      severity: 'crit',
      msg: 'hostStateStale',
      params: { age: hs.at ? age : '∞' },
    });
    return out;
  }
  // Restore quarantine: worker and bankfeed are stopped on purpose until the owner has decided every
  // open order; one notice (owner text 2026-12-04) instead of their down/missing alerts. One of them
  // running or restarting meanwhile may pay an order twice: crit, at once (owner decision M3).
  if (hs.quarantine) {
    out.push({ key: 'quarantine', severity: 'warn', msg: 'restoreQuarantine', params: {} });
    const live = ['worker', 'bankfeed'].filter((s) =>
      ['running', 'restarting'].includes(hs.containers.get(s)?.status ?? ''),
    );
    if (live.length > 0) {
      out.push({
        key: 'quarantine-breach',
        severity: 'crit',
        msg: 'restoreQuarantineBreach',
        params: {},
      });
    }
  }
  for (const svc of expected) {
    const c = hs.containers.get(svc);
    if (hs.quarantine && (svc === 'worker' || svc === 'bankfeed')) continue;
    if (!c) {
      out.push({ key: `ctr:${svc}`, severity: 'crit', msg: 'containerMissing', params: { svc } });
      continue;
    }
    if (c.status !== 'running') {
      out.push({
        key: `ctr:${svc}`,
        severity: 'crit',
        msg: 'containerDown',
        params: { svc, status: c.status, exit: c.exit },
      });
    } else if (c.health === 'unhealthy') {
      out.push({ key: `ctr:${svc}`, severity: 'crit', msg: 'containerUnhealthy', params: { svc } });
    }
    if (c.oom)
      out.push({ key: `oom:${svc}`, severity: 'crit', msg: 'containerOom', params: { svc } });
    const h = (history[svc] ??= []);
    if (h.length && c.restarts < h[h.length - 1][1]) h.length = 0;
    h.push([nowSec, c.restarts]);
    while (h.length > 1 && h[0][0] < nowSec - opts.loopWindowSec) h.shift();
    const n = c.restarts - h[0][1];
    if (n >= opts.loopCount) {
      out.push({
        key: `loop:${svc}`,
        severity: 'crit',
        msg: 'containerRestarts',
        params: { svc, n, min: Math.round(opts.loopWindowSec / 60) },
      });
    }
  }
  return out;
}

/** Redis memory: the container's usage against maxmemory (noeviction: a full Redis refuses writes). */
export function checkRedisMemory(hs, service, maxBytes, warnPct) {
  const c = hs.containers.get(service);
  if (!c || c.memBytes === null || !maxBytes) return [];
  const p = pct(c.memBytes, maxBytes);
  if (p < warnPct) return [];
  return [
    {
      key: 'redismem',
      severity: p >= 95 ? 'crit' : 'warn',
      msg: 'redisMemory',
      params: { pct: p, usedMb: mb(c.memBytes), maxMb: mb(maxBytes), limit: warnPct },
    },
  ];
}

/** Days until the certificate served for `host` expires (SNI = host). Rejects on any error. */
export function tlsDaysLeft(host, connectHost = host, port = 443, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    // rejectUnauthorized stays on: an invalid chain is itself a problem worth an alert.
    const sock = connect({ host: connectHost, port, servername: host, timeout: timeoutMs }, () => {
      const cert = sock.getPeerCertificate();
      sock.end();
      if (!cert?.valid_to) return reject(new Error('no certificate'));
      resolve(Math.floor((Date.parse(cert.valid_to) - Date.now()) / 86400000));
    });
    sock.on('timeout', () => sock.destroy(new Error('timeout')));
    sock.on('error', (e) => reject(e));
  });
}

/**
 * Backup freshness from the backup container's state files (deploy/backup/bin/backup-lib.sh):
 * <kind>.ok.json { at } and <kind>.err.json { at, detail }. maxAge per kind in seconds; a kind
 * with no success yet counts from the monitor's first start (graceStart).
 */
export function checkBackups(dir, maxAge, nowSec, graceStart) {
  const out = [];
  const read = (name) => {
    try {
      return JSON.parse(readFileSync(`${dir}/${name}`, 'utf8'));
    } catch {
      return null;
    }
  };
  for (const [kind, limit] of Object.entries(maxAge)) {
    const ok = read(`${kind}.ok.json`);
    const err = read(`${kind}.err.json`);
    if (err && (!ok || err.at >= ok.at)) {
      out.push({
        key: `bkerr:${kind}`,
        severity: 'crit',
        msg: 'backupFailed',
        params: { kind, detail: String(err.detail ?? '').slice(0, 80) },
      });
    }
    const since = ok ? ok.at : graceStart;
    if (nowSec - since > limit) {
      out.push({
        key: `bkage:${kind}`,
        severity: 'crit',
        msg: ok ? 'backupStale' : 'backupNever',
        params: {
          kind,
          ageMin: Math.round((nowSec - since) / 60),
          limitMin: Math.round(limit / 60),
        },
      });
    }
  }
  return out;
}
