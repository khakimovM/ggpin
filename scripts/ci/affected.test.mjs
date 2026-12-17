import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { affectedSuites, plan, SUITES } from './affected.mjs';

const suitesOf = (...files) => [...affectedSuites(files)].sort();
const ALL = [...SUITES].sort();

test('docs, markdown and unit test files need no e2e suite', () => {
  assert.deepEqual(
    suitesOf(
      'docs/04-API-CONTRACT.md',
      'apps/web/README.md',
      'apps/admin/src/features/admins/__tests__/admin-replay.test.tsx',
      'apps/api/src/modules/quotes/__tests__/quotes.service.spec.ts',
      'packages/shared/src/__tests__/money.test.ts',
    ),
    [],
  );
});

test('an app selects only the suites that run it', () => {
  assert.deepEqual(suitesOf('apps/admin/src/main.tsx'), ['admin']);
  assert.deepEqual(suitesOf('apps/web/src/app/page.tsx'), ['lighthouse', 'web', 'webkit']);
  assert.deepEqual(suitesOf('apps/worker/src/main.ts'), ['webReal', 'worker']);
  assert.deepEqual(suitesOf('apps/api/src/main.ts'), ['api', 'webReal', 'worker']);
});

test('e2e specs and the helpers the flow suite imports still select their suites', () => {
  const backend = ['api', 'webReal', 'worker'];
  assert.deepEqual(suitesOf('apps/api/src/a/__tests__/x.e2e-spec.ts'), backend);
  assert.deepEqual(suitesOf('apps/api/src/a/__tests__/payments-e2e.helpers.ts'), backend);
  assert.deepEqual(suitesOf('apps/web/e2e/store/order.spec.ts'), ['lighthouse', 'web', 'webkit']);
});

test('every e2e test file of the repository selects the suite that runs it', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0');
  const owners = [
    [/^apps\/api\/.*\.e2e-spec\.ts$/, 'api'],
    [/^apps\/worker\/.*\.e2e-spec\.ts$/, 'worker'],
    [/^e2e\/flow\/.*\.e2e-spec\.ts$/, 'worker'],
    [/^packages\/db\/.*\.e2e\.test\.ts$/, 'db'],
    [/^apps\/web\/e2e\/.*\.spec\.ts$/, 'web'],
    [/^apps\/admin\/e2e\/.*\.spec\.ts$/, 'admin'],
  ];
  for (const [pattern, suite] of owners) {
    const own = files.filter((file) => pattern.test(file));
    assert.ok(own.length > 0, `no file matches ${pattern}`);
    for (const file of own) assert.ok(affectedSuites([file]).has(suite), `${file} -> ${suite}`);
  }
});

test('the message catalogs select the DB suite: its seed test reads them', () => {
  assert.ok(affectedSuites(['packages/i18n/uz.json']).has('db'));
});

test('a shared package selects everything built from it', () => {
  assert.deepEqual(suitesOf('packages/shared/src/money.ts'), ALL);
  assert.deepEqual(suitesOf('packages/db/prisma/schema.prisma'), [
    'api',
    'db',
    'webReal',
    'worker',
  ]);
});

test('the production grants select the DB and api suites, the rest of deploy/ none', () => {
  assert.deepEqual(suitesOf('deploy/postgres/grants.sql'), ['api', 'db']);
  assert.deepEqual(suitesOf('deploy/vps/preflight.sh'), []);
});

test('fail closed: an unknown path or a root config selects everything', () => {
  for (const file of [
    'package-lock.json',
    'turbo.json',
    '.github/workflows/ci.yml',
    'apps/new/x.ts',
  ]) {
    assert.deepEqual(suitesOf('docs/a.md', file), ALL, file);
  }
});

test('plan: everything gives every shard; nothing gives empty matrices', () => {
  const full = plan(new Set(SUITES));
  assert.equal(full.web.length, 8);
  assert.deepEqual(full.web.at(-1), { name: '8/8', args: '--shard=8/8' });
  assert.deepEqual(full.admin, ['1/2', '2/2']);
  assert.deepEqual(
    full.backend.map((b) => b.name),
    ['api 1/2', 'api 2/2', 'worker + flow', 'db'],
  );
  const none = plan(new Set());
  assert.deepEqual(none, { backend: [], web: [], admin: [], webkit: false, lighthouse: false });
});

test('plan: a backend change runs only the real-API browser journeys', () => {
  assert.deepEqual(plan(affectedSuites(['apps/api/src/main.ts'])).web, [
    { name: 'real-api', args: '--project=real-api' },
  ]);
});
