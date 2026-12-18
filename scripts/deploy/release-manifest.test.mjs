// Release manifest checks of deploy/release-lib.sh (check_manifest) and deploy/release-state.sh
// (backup_image_check), run in bash with `docker` replaced by a shell function: no daemon, no
// registry, no network. BACKUP_IMAGE is an optional manifest line (deploy/vps/README-5.md): old
// manifests without it must still pass, so rollback.sh keeps working.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const posix = (p) => p.replaceAll('\\', '/');
const DEPLOY = posix(resolve(fileURLToPath(new URL('../../deploy', import.meta.url))));
const DIR = mkdtempSync(join(tmpdir(), 'ggpin-manifest-'));
after(() => rmSync(DIR, { recursive: true, force: true }));

const PREFIX = 'ghcr.io/khakimovm';
const SHA = 'a'.repeat(40);
const DIGEST = `sha256:${'b'.repeat(64)}`;
const NAMES = ['api', 'web', 'admin', 'worker', 'migrate', 'proxy'];
const base = (env = 'production') => [
  '# ggpin release manifest',
  `GGPIN_RELEASE=${SHA}`,
  `GGPIN_RELEASE_ENV=${env}`,
  ...NAMES.map((n) => `${n.toUpperCase()}_IMAGE=${PREFIX}/ggpin-${n}@${DIGEST}`),
];
const BACKUP = `BACKUP_IMAGE=${PREFIX}/ggpin-backup@${DIGEST}`;

let n = 0;
const file = (lines) => {
  n += 1;
  const p = join(DIR, `m${n}.manifest`);
  writeFileSync(p, `${lines.join('\n')}\n`);
  return posix(p);
};

// Stub docker: labels and pull results come from FAKE_* variables; every call is logged.
const PRELUDE = `
set -u
. "$DEPLOY/release-lib.sh"; . "$DEPLOY/release-state.sh"
PROJECT=ggpin REGISTRY_PREFIX=${PREFIX} REHEARSAL=\${REHEARSAL:-0} ENV_NAME=\${ENV_NAME:-production}
docker() {
  echo "docker $*" >&2
  case "$1 $2" in
    "pull -q") [ "\${FAKE_PULL:-0}" = 0 ] ;;
    "image inspect")
      [ "\${FAKE_MISSING:-0}" = 1 ] && return 1
      case "$*" in
        *revision*) echo "\${FAKE_REV:-${SHA}}" ;;
        *source-tree*${DIGEST}*) echo "\${FAKE_TREE_NEW:-t1}" ;;
        *source-tree*) echo "\${FAKE_TREE_CUR:-}" ;;
      esac ;;
    *) return 1 ;;
  esac
}
`;

const bash = (script, env = {}) => {
  const r = spawnSync('bash', ['-c', PRELUDE + script], {
    encoding: 'utf8',
    env: { ...process.env, DEPLOY, ...env },
  });
  assert.equal(r.error, undefined, `bash not runnable: ${r.error}`);
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const check = (path, env) => bash(`check_manifest "${path}"`, env);

test('check_manifest: an old manifest without BACKUP_IMAGE is accepted (rollback target)', () => {
  assert.equal(check(file(base())).code, 0);
});

test('check_manifest: a manifest with one BACKUP_IMAGE line is accepted', () => {
  assert.equal(check(file([...base(), BACKUP])).code, 0);
});

test('check_manifest: refusals', () => {
  const cases = {
    'BACKUP_IMAGE twice': [...base(), BACKUP, BACKUP],
    'backup from another repository': [...base(), `BACKUP_IMAGE=${PREFIX}/ggpin-api@${DIGEST}`],
    'backup as a local tag': [...base(), 'BACKUP_IMAGE=ggpin-backup:27001b3'],
    'backup without a value': [...base(), 'BACKUP_IMAGE='],
    'unknown key': [...base(), `MONITOR_IMAGE=${PREFIX}/ggpin-monitor@${DIGEST}`],
    'lower-case key': [...base(), `backup_image=${PREFIX}/ggpin-backup@${DIGEST}`],
    'line without =': [...base(), 'BACKUP_IMAGE'],
    'a required image missing': base().filter((l) => !l.startsWith('PROXY_IMAGE=')),
    'staging manifest for production': [...base('staging'), BACKUP],
  };
  for (const [name, lines] of Object.entries(cases)) {
    const r = check(file(lines));
    assert.notEqual(r.code, 0, `${name} must be refused:\n${r.out}`);
    assert.match(r.out, /FAIL manifest/, name);
  }
});

const backupCheck = (lines, env = {}, composeImage = 'ggpin-backup:27001b3') => {
  const compose = file([`BACKUP_IMAGE=${composeImage}`]);
  return bash(
    `COMPOSE_ENV="${compose}"; WARNINGS=0; backup_image_check "${file(lines)}" 1; rc=$?; echo "rc=$rc warnings=$WARNINGS"`,
    env,
  );
};

test('backup_image_check: an old manifest is not pulled', () => {
  const r = backupCheck(base());
  assert.match(r.out, /rc=0 warnings=0/);
  assert.doesNotMatch(r.out, /docker pull/);
});

test('backup_image_check: staging never pulls the backup image', () => {
  const r = backupCheck([...base('staging'), BACKUP], { ENV_NAME: 'staging' });
  assert.match(r.out, /rc=0 warnings=0/);
  assert.doesNotMatch(r.out, /docker pull/);
});

test('backup_image_check: the old local image in compose.env gives one WARN, nothing fails', () => {
  const r = backupCheck([...base(), BACKUP]);
  assert.match(r.out, /docker pull -q/);
  assert.match(r.out, /rc=0 warnings=1/);
  assert.match(r.out, /never switches the backup/);
});

test('backup_image_check: same source tree in compose.env, no WARN', () => {
  const r = backupCheck(
    [...base(), BACKUP],
    { FAKE_TREE_CUR: 't1' },
    `${PREFIX}/ggpin-backup@sha256:${'c'.repeat(64)}`,
  );
  assert.match(r.out, /rc=0 warnings=0/);
  assert.match(r.out, /same deploy\/backup content/);
});

test('backup_image_check: compose.env already runs this release image', () => {
  const r = backupCheck([...base(), BACKUP], {}, `${PREFIX}/ggpin-backup@${DIGEST}`);
  assert.match(r.out, /rc=0 warnings=0/);
  assert.match(r.out, /runs this release's backup image/);
});

test('backup_image_check: wrong revision label or failed pull stops the deploy', () => {
  assert.match(backupCheck([...base(), BACKUP], { FAKE_REV: 'z'.repeat(40) }).out, /rc=1/);
  assert.match(backupCheck([...base(), BACKUP], { FAKE_PULL: '1' }).out, /rc=1/);
});

test('backup_image_check: pulled but not on the host stops the deploy', () => {
  const r = backupCheck([...base(), BACKUP], { FAKE_MISSING: '1' });
  assert.match(r.out, /rc=1/);
  assert.match(r.out, /BACKUP_IMAGE not on this host/);
});

test('backup_image_check: the rehearsal only warns (missing image, other revision)', () => {
  const missing = backupCheck([...base(), BACKUP], {
    REHEARSAL: '1',
    ENV_NAME: 'any',
    FAKE_MISSING: '1',
  });
  assert.match(missing.out, /rc=0 warnings=1/);
  assert.match(missing.out, /rehearsal: BACKUP_IMAGE not on this host/);
  const rev = backupCheck([...base(), BACKUP], {
    REHEARSAL: '1',
    ENV_NAME: 'any',
    FAKE_REV: 'z'.repeat(40),
  });
  assert.match(rev.out, /rehearsal: BACKUP_IMAGE revision label/);
  assert.match(rev.out, /rc=0/);
});
