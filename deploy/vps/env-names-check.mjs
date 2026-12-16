#!/usr/bin/env node
// Repo test (P11-S5 rounds 7-8, CR blocker / SA S5D-6-1): every environment name an app role reads
// (apps/*/src/config) must be allowed by preflight for that container, i.e. be set by
// deploy/compose.prod.yml for the service or appear (also as #NAME=) in deploy/env/<service>.env.example.
// Otherwise the documented flow (or a tunable) FAILs preflight's environment allowlist
// (deploy/vps/preflight-envfacts.py). Every file of the two config directories is either in a role or
// in IGNORED with its reason (CR r8 #3). Also: every `$E /etc/ggpin/<svc>.env NAME` line of the
// runbooks names an allowed NAME.
// Also (SA L-4): preflight's WORKER_ONLY_NAMES / API_ONLY_NAMES equal packages/shared/src/env-secrets.ts.
// Usage: node deploy/vps/env-names-check.mjs [repo-root]   exit 0 = all allowed, 1 = a gap.
// Reads source files only; prints names, never values.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.argv[2] ?? fileURLToPath(new URL('../..', import.meta.url));
const W = 'apps/worker/src/config/';
const A = 'apps/api/src/config/';
// Files whose names a role reads at boot (healthcheck and CLIs share the role's env file).
const ROLES = {
  api: [
    `${A}env.ts`,
    `${A}env-security.ts`,
    `${A}topup-env.ts`,
    `${A}watchdog-env.ts`,
    `${A}admin-origin-env.ts`,
    `${A}admin-write-env.ts`,
    `${A}beta-env.ts`,
    `${A}db-url-env.ts`,
    `${A}hot-wallet-env.ts`,
    `${A}checkout-limit-env.ts`,
    `${A}broadcast-env.ts`,
  ],
  worker: [
    `${W}env.ts`,
    `${W}buypin-env.ts`,
    `${W}buypin-record-env.ts`,
    `${W}fragment-session-env.ts`,
    `${W}healthcheck-env.ts`,
    `${W}order-reconcile-env.ts`,
    `${W}pricing-env.ts`,
    `${W}simulated-payee.ts`,
    `${W}supplier-env.ts`,
    `${W}ton-env.ts`,
    `${W}ton-env-live.ts`,
    `${W}ton-witness-env.ts`,
    `${W}worker-role.ts`,
  ],
  bankfeed: [
    `${W}env.ts`,
    `${W}bank-feed-env.ts`,
    `${W}bank-feed-login-env.ts`,
    `${W}topup-env.ts`,
    `${W}healthcheck-env.ts`,
    `${W}secret-file.ts`,
    `${W}worker-role.ts`,
  ],
};
// Config files no role reads names from, each with its reason.
const IGNORED = {
  [`${A}config.module.ts`]: 'Nest wiring, no names',
  [`${A}trust-proxy.ts`]: 'parses TRUST_PROXY handed in by env.ts',
  [`${A}telegram-id-list.ts`]: 'parses the id lists env.ts and beta-env.ts name',
  [`${A}cli-session-env.ts`]:
    'SSH_CONNECTION/SUDO_USER come from `exec -e` (README-2), never from the env file',
  [`${W}config.module.ts`]: 'Nest wiring, no names',
  [`${W}env-security.ts`]: 'helpers, no names',
  [`${W}ton-api-key.ts`]: 'reads the key env.ts parsed',
  [`${W}wallet-secret.ts`]: 'reads the key file env.ts named',
  [`${W}network-env.ts`]:
    'lists proxy/TLS names only to REFUSE them at boot (they are DENY in preflight too)',
  [`${W}dev-database-guard.ts`]: 'NODE_ENV and DATABASE_URL as env.ts parsed them',
  [`${W}inject-guard.ts`]: 'lists names only to REFUSE them (PGOPTIONS, the other role)',
  [`${W}fragment-import-env.ts`]: 'one-off CLI in the keytool container (worker.env names)',
  [`${W}fragment-record-env.ts`]: 'local recorder CLI; refuses NODE_* names, never in production',
  [`${W}ton-cli-env.ts`]: 'one-off CLI in the keytool container (worker.env names)',
  [`${W}ton-witness-cli-env.ts`]:
    'one-off ton:witness-check in the keytool container (names of ton-witness-env.ts)',
  [`${W}ton-selftest-env.ts`]:
    'local ton:selftest --record; OneDrive* roots only, refused in production',
};
// UPPER_CASE keys of parsed config objects and JS constants: not environment names.
const NOT_ENV = new Set(
  (
    'MAX_SAFE_INTEGER BAD_KEY NEVER WORKER_CONFIG APP_CONFIG CAPACITY_HOLD_SEC DAILY_MAX_TIYIN INTENT_TTL_SEC ' +
    'LATE_GRACE_SEC NEW_ACCOUNT_AGE_SEC NEW_ACCOUNT_DAILY_MAX_TIYIN MAX_TIYIN MIN_TIYIN STEP_TIYIN ' +
    'HEARTBEAT_MAX_AGE_SEC SUFFIX_MAX_SOM TON_WITNESS BUYPIN ' +
    // FX pair names (pricing-env.ts liveFxBounds), not variables.
    'TON_USDT USDT_UZS'
  ).split(' '),
);
// Names a role's files mention only to REFUSE them (inline keys: they come as Docker-secret files)
// or that belong to the other role of the shared worker schema (D-76).
const INLINE_KEYS = [
  'WALLET_ENC_KEY',
  'FRAGMENT_SESSION_ENC_KEY',
  'TON_WALLET_SECRET',
  'BANK_FEED_ENC_KEY',
];
const REFUSED = {
  api: [],
  worker: [
    ...INLINE_KEYS,
    'BUYPIN_API_KEY',
    // Compose alone may set it (as TON_WITNESS_API_KEY_FILE). Remove this line in the change that adds
    // the buypin_api_key secret to compose.prod.yml; until then BUYPIN_MODE stays off in production.
    'BUYPIN_API_KEY_FILE',
    'BANK_FEED_API_HASH',
    'BANK_FEED_SESSION_ENC',
    'BANK_FEED_ENC_KEY_FILE',
  ],
  bankfeed: [
    ...INLINE_KEYS,
    // The TON_* entries (TON_WITNESS_* included) are documentation only: FULFILLMENT_PREFIXES ^TON_
    // (preflight-select.sh) already refuses them in bankfeed.env.
    ...(
      'WALLET_ENC_KEY_FILE TON_MNEMONIC_ENC TON_API_KEY TON_API_ENDPOINT TON_NETWORK TON_MAX_PER_ORDER_NANO ' +
      'TON_MAX_DAILY_NANO TON_MIN_BALANCE_ALERT_NANO RESELLER_STARS_API_KEY RESELLER_STARS_API_URL ' +
      'SUPPLIER_MAX_DAILY_MICRO_USDT SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT SUPPLIER_CONFIRM_TIMEOUT_MS ' +
      'SUPPLIER_MAX_PER_ORDER_MICRO_USDT PRICE_TOLERANCE_BPS TON_WITNESS_ENDPOINT TON_WITNESS_API_KEY_FILE ' +
      // K1/K2 live price sources (pricing-env.ts): fulfillment only.
      'FX_USDT_UZS_MIN FX_USDT_UZS_MAX FX_TON_USDT_MIN FX_TON_USDT_MAX FX_USDT_UZS_SPREAD_BPS ' +
      'FX_SOURCE_MAX_DIVERGENCE_BPS FX_DOWNSIDE_MAX_BPS FRAGMENT_STAR_PRICE_MICRO_USD FRAGMENT_PREMIUM_3M_PRICE_MICRO_USD ' +
      'FRAGMENT_PREMIUM_6M_PRICE_MICRO_USD FRAGMENT_PREMIUM_12M_PRICE_MICRO_USD'
    ).split(' '),
  ],
};

const read = (p) => readFileSync(join(root, p), 'utf8');
// Schema keys, x.NAME / x['NAME'] reads and 'A_B' string constants (CR r8 #4).
function schemaNames(file) {
  const s = read(file);
  const names = new Set();
  for (const m of s.matchAll(/^\s+([A-Z][A-Z0-9_]{2,}):/gm)) names.add(m[1]);
  for (const m of s.matchAll(/\.([A-Z][A-Z0-9_]{2,})\b/g)) names.add(m[1]);
  for (const m of s.matchAll(/\[['"]([A-Z][A-Z0-9_]{2,})['"]\]/g)) names.add(m[1]);
  for (const m of s.matchAll(/['"`]([A-Z][A-Z0-9]*_[A-Z0-9_]+)['"`]/g)) names.add(m[1]);
  for (const n of NOT_ENV) names.delete(n);
  return names;
}
// NAME= and #NAME= only (no space after '#': a prose comment is not an allowed name; CR r8 #6).
function exampleNames(svc) {
  const names = new Set();
  for (const m of read(`deploy/env/${svc}.env.example`).matchAll(/^#?([A-Z][A-Z0-9_]*)=/gm))
    names.add(m[1]);
  return names;
}
// `environment:` keys of one service in compose.prod.yml (2-space service indent, 6-space keys).
function composeNames(svc) {
  const names = new Set();
  let inSvc = false;
  let inEnv = false;
  for (const l of read('deploy/compose.prod.yml').split('\n')) {
    if (/^ {2}\S/.test(l)) inSvc = l.trim() === `${svc}:`;
    if (!inSvc) continue;
    if (/^ {4}\S/.test(l)) inEnv = l.trim() === 'environment:';
    const m = inEnv && /^ {6}([A-Z][A-Z0-9_]*):/.exec(l);
    if (m) names.add(m[1]);
  }
  return names;
}

let gaps = 0;
const gap = (msg) => {
  gaps += 1;
  console.log(`FAIL  ${msg}`);
};
const covered = new Set([...Object.values(ROLES).flat(), ...Object.keys(IGNORED)]);
for (const dir of [W, A]) {
  for (const f of readdirSync(join(root, dir))) {
    if (f.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(f) && !covered.has(dir + f))
      gap(`${dir}${f}: in no role and not IGNORED (decide which env file it reads)`);
  }
}
const allowed = {};
for (const [svc, files] of Object.entries(ROLES)) {
  allowed[svc] = new Set([...exampleNames(svc), ...composeNames(svc)]);
  const names = new Set(files.flatMap((f) => [...schemaNames(f)]));
  const missing = [...names]
    .filter((n) => !allowed[svc].has(n) && !REFUSED[svc].includes(n))
    .sort();
  if (missing.length)
    gap(
      `${svc}: read by the app but neither in compose nor deploy/env/${svc}.env.example: ${missing.join(' ')}`,
    );
  else console.log(`PASS  ${svc}: ${names.size} names read, all allowed (or refused on purpose)`);
}
allowed.migrate = new Set([...exampleNames('migrate'), ...composeNames('migrate')]);
for (const doc of ['deploy/vps/SECRETS.md', 'deploy/vps/README-3.md', 'deploy/vps/README-2.md']) {
  for (const m of read(doc).matchAll(
    /\$E\s+\/etc\/ggpin\/(api|worker|bankfeed|migrate)\.env\s+([A-Z][A-Z0-9_]*)/g,
  )) {
    if (!allowed[m[1]].has(m[2]))
      gap(`${doc}: \`$E ... ${m[1]}.env ${m[2]}\` writes a name preflight would refuse`);
  }
}
// One line rule for env files in two places (CR r9 #4): env-set.sh and preflight-select.sh must agree.
const lineRe = (doc) =>
  read(doc)
    .split('\n')
    .find((l) => l.startsWith('ENV_LINE_RE='));
const [r1, r2] = [lineRe('deploy/vps/env-set.sh'), lineRe('deploy/vps/preflight-select.sh')];
if (!r1 || r1 !== r2)
  gap('ENV_LINE_RE differs between env-set.sh and preflight-select.sh (or is missing)');
// SA L-4: preflight's WORKER_ONLY_NAMES / API_ONLY_NAMES (preflight-select.sh) are a copy of the apps'
// WORKER_ONLY_SECRETS / API_ONLY_SECRETS (packages/shared/src/env-secrets.ts): the same set, so a name
// added on one side only fails here instead of passing preflight while the app refuses it (or back).
const sharedList = (name) => {
  const m = new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const;`).exec(
    read('packages/shared/src/env-secrets.ts'),
  );
  if (!m) return null;
  const body = m[1].replace(/\/\/.*$/gm, '');
  // SA I-1: names only; a spread, a variable or a computed entry would hide a name from this check.
  if (body.replace(/'[A-Z][A-Z0-9_]*'/g, '').replace(/[\s,]/g, '') !== '') return null;
  return [...body.matchAll(/'([A-Z][A-Z0-9_]*)'/g)].map((x) => x[1]);
};
const preflightList = (name) => {
  // SA I-1 / I-6: exactly one assignment of the name in the whole file, unanchored, so `+=`,
  // `declare -g -x NAME=`, `typeset`, `readonly` and a mid-line `; NAME+=` count too. Comments are
  // dropped first (a whole `#` line, and ` # ...` after code).
  const lines = read('deploy/vps/preflight-select.sh')
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .map((l) => l.replace(/\s#.*$/, ''));
  const hits = lines.join('\n').match(new RegExp(`(^|[;&\\s])${name}\\+?=`, 'gm')) ?? [];
  const line = hits.length === 1 ? lines.find((l) => l.startsWith(`${name}="`)) : undefined;
  const m = line && /^[A-Z_]+="([A-Z0-9_ ]*)"$/.exec(line);
  return m ? m[1].split(' ').filter(Boolean) : null;
};
for (const [shell, shared] of [
  ['WORKER_ONLY_NAMES', 'WORKER_ONLY_SECRETS'],
  ['API_ONLY_NAMES', 'API_ONLY_SECRETS'],
]) {
  const [a, b] = [preflightList(shell), sharedList(shared)];
  if (!a || !b || a.length === 0 || b.length === 0) {
    gap(
      `${shell} (preflight-select.sh: one plain assignment) or ${shared} (env-secrets.ts: names only): not found, empty or not plain`,
    );
    continue;
  }
  const [sa, sb] = [new Set(a), new Set(b)];
  const onlyShell = [...sa].filter((n) => !sb.has(n)).sort();
  const onlyShared = [...sb].filter((n) => !sa.has(n)).sort();
  const dup = a.length !== sa.size || b.length !== sb.size;
  if (onlyShell.length || onlyShared.length || dup)
    gap(
      `${shell} != ${shared}: only in preflight [${onlyShell.join(' ')}], only in env-secrets.ts [${onlyShared.join(' ')}]${dup ? ', duplicates' : ''}`,
    );
  else console.log(`PASS  ${shell} == ${shared} (${sa.size} names)`);
}
console.log(`SUMMARY gaps=${gaps}`);
process.exit(gaps ? 1 : 0);
