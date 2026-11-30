// P11-S6-B2 runner for `npm run test:roles -w worker` (plan §8.2): starts the production Redis
// image (the digest of deploy/compose.prod.yml, never pulled) with the real deploy/redis/redis.conf
// and deploy/env/redis-users.acl.example filled with FAKE passwords, then runs the Redis ACL role
// suites (jest-roles.json) against it, and always removes the container, the network and the
// temporary ACL file, also on a failure or a signal.
//
// Why the port is published (on 127.0.0.1 only) instead of an `--internal` network: jest runs on
// the host (its resolver has a native binding built for the host OS, so it cannot run inside a
// Linux container from this node_modules), and Docker publishes no port from an internal network.
// The container sits on its own throw-away bridge network, reachable from this machine only.
//
// REDIS_ACL_TEMPLATE=<file> / REDIS_ACL_CONF=<file> run the suites against another ACL template or
// redis.conf (the mutant runs, on copies). Extra arguments go to jest unchanged.
//
// The test server gets ONE user the template does not have: `conftest` (fake password, CONFIG GET
// only), appended here so redis-acl-conf.roles-spec.ts can read the limits redis.conf really set
// (databases, maxclients, ...). No production user may run CONFIG; this user never leaves this file.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER = resolve(HERE, '..', '..');
const REPO = resolve(WORKER, '..', '..');
const COMPOSE = join(REPO, 'deploy', 'compose.prod.yml');
const REDIS_CONF = process.env.REDIS_ACL_CONF ?? join(REPO, 'deploy', 'redis', 'redis.conf');
const TEMPLATE =
  process.env.REDIS_ACL_TEMPLATE ?? join(REPO, 'deploy', 'env', 'redis-users.acl.example');
// The users whose `#<sha256-of-NAME-password>` placeholder the template carries.
const PASSWORD_USERS = ['ops', 'api', 'worker', 'bankfeed'];
const tag = `ggpin-redis-acl-${process.pid}`;

function fail(message) {
  console.error(`test:roles: ${message}`);
  process.exit(1);
}

function docker(args, { allowFail = false } = {}) {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.error) fail(`docker is not available: ${result.error.message}`);
  if (result.status !== 0 && !allowFail) {
    throw new Error(`docker ${args[0]} failed: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout.trim();
}

// The very image production runs: one source of truth, compose.prod.yml.
function composeRedisImage() {
  const match = /^\s*image:\s*\$\{REDIS_IMAGE:-(redis:[^@}\s]+@sha256:[0-9a-f]{64})\}\s*$/m.exec(
    readFileSync(COMPOSE, 'utf8'),
  );
  if (!match) fail(`no pinned redis image (redis:<tag>@sha256:<digest>) found in ${COMPOSE}`);
  return match[1];
}

// Test passwords only, in the `<name>-pw-secret` form the gitleaks allowlist carries; the suites
// log in with the same values (acl-client.ts).
function fakeAclFile(template) {
  let text = readFileSync(template, 'utf8');
  for (const user of PASSWORD_USERS) {
    const hash = createHash('sha256').update(`${user}-pw-secret`).digest('hex');
    text = text.split(`<sha256-of-${user}-password>`).join(hash);
  }
  if (text.includes('<'))
    fail(`a placeholder is left in ${template} after filling the test hashes`);
  if (/^user conftest /m.test(text))
    fail(`${template} must not define the test-only conftest user`);
  const conftest = createHash('sha256').update('conftest-pw-secret').digest('hex');
  const line = `user conftest on #${conftest} resetkeys resetchannels -@all +config|get`;
  return `${text.replace(/\n*$/, '')}\n${line}\n`;
}

let workDir;
let jest;
function cleanup() {
  docker(['rm', '-f', tag], { allowFail: true });
  docker(['network', 'rm', tag], { allowFail: true });
  if (workDir) rmSync(workDir, { recursive: true, force: true });
  workDir = undefined;
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    jest?.kill(signal);
    cleanup();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  });
}

async function waitForPong() {
  for (let i = 0; i < 50; i += 1) {
    const out = docker(
      [
        'exec',
        tag,
        'redis-cli',
        '--no-auth-warning',
        '--user',
        'healthcheck',
        '--pass',
        'x',
        'ping',
      ],
      { allowFail: true },
    );
    if (out === 'PONG') return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`redis did not answer PING:\n${docker(['logs', tag], { allowFail: true })}`);
}

async function main() {
  const image = composeRedisImage();
  if (spawnSync('docker', ['image', 'inspect', image], { encoding: 'utf8' }).status !== 0) {
    fail(`the redis image ${image} is not present locally; this run never pulls (--pull never)`);
  }
  const aclText = fakeAclFile(TEMPLATE);
  workDir = mkdtempSync(join(tmpdir(), 'ggpin-redis-acl-'));
  const aclFile = join(workDir, 'redis_users_acl');
  writeFileSync(aclFile, aclText);
  // Redis runs as 999:999 (compose) and must read the mounted file on a Linux host too.
  chmodSync(workDir, 0o755);
  chmodSync(aclFile, 0o644);

  docker(['network', 'create', tag]);
  // As compose (x-hardened + service redis); /data is a tmpfs here instead of the volume.
  const runFlags = [
    ['--name', tag],
    ['--network', tag],
    ['--user', '999:999'],
    ['--read-only'],
    ['--cap-drop', 'ALL'],
    ['--security-opt', 'no-new-privileges:true'],
    ['--tmpfs', '/data:uid=999,gid=999'],
    ['-p', '127.0.0.1::6379'],
    ['-v', `${REDIS_CONF}:/usr/local/etc/redis/redis.conf:ro`],
    ['-v', `${aclFile}:/run/secrets/redis_users_acl:ro`],
  ].flat();
  const command = ['redis-server', '/usr/local/etc/redis/redis.conf'];
  docker(['run', '-d', '--rm', '--pull', 'never', ...runFlags, image, ...command]);
  await waitForPong();
  const port = /:(\d+)\s*$/m.exec(docker(['port', tag, '6379/tcp']))?.[1];
  if (!port) throw new Error('no published port for redis');
  console.log(
    `test:roles: redis ${image} on 127.0.0.1:${port}, ACL ${TEMPLATE}, conf ${REDIS_CONF}`,
  );

  const jestBin = join(REPO, 'node_modules', 'jest', 'bin', 'jest.js');
  const args = [
    jestBin,
    '--config',
    join(WORKER, 'jest-roles.json'),
    '--runInBand',
    ...process.argv.slice(2),
  ];
  jest = spawn(process.execPath, args, {
    cwd: WORKER,
    stdio: 'inherit',
    env: { ...process.env, REDIS_ACL_HOST: '127.0.0.1', REDIS_ACL_PORT: port },
  });
  return await new Promise((done) => jest.on('exit', (code) => done(code ?? 1)));
}

let code = 1;
try {
  code = await main();
} catch (error) {
  console.error(`test:roles: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  cleanup();
}
process.exit(code);
