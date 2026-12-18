import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import type { QueueProcess } from './queues';
import { REDIS_KEY_OWNERS, redisPatternMatches } from './redis-key-owners';

// The other half of redis-key-owners.test.ts. That test compares the map with the ACL file, so a key
// prefix added to the code and to NEITHER of them passed it, and the code got NOPERM in production
// (2026-12-17: `adm:login-fail:*`, the admin login lock, was silently off for a week because its
// reader fails open). Here the map is compared with the CODE: every string literal of the api,
// worker and shared sources that has the shape of a Redis key (`word:...`, no space) must fall under
// a pattern the process may use, or be named in NOT_REDIS with what it is. Fail-closed: a new
// `word:` literal nobody classified is red.
//
// It reads the syntax tree, so a key named in a comment is no key. What it CANNOT see, so a green run
// does not prove it (the `*.roles-spec.ts` suites run the real code under the real ACL for that):
// - a key without `:`, and one whose first part is computed (`${prefix}:x`; the constant behind
//   `prefix` is seen) or joined with `+` from parts of which none has the shape;
// - a key built inside a Lua script (`KEYS[1] .. ':x'`, `'x:' .. ARGV[1]`): the script is one literal
//   with spaces. Our scripts must take every key through KEYS;
// - the KIND of access: any access of the process passes, so a write to a key it may only read is
//   not caught, nor is a missing `%R~` / `%W~`;
// - the COMMAND: one the ACL denies to every user (KEYS, CONFIG, ...) has no key to look at;
// - keys the libraries build (BullMQ): redis-key-owners.test.ts derives those from the queue list.

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
type Scope = 'api' | 'worker' | 'shared';
const ROOTS: Readonly<Record<Scope, string>> = {
  api: 'apps/api/src',
  worker: 'apps/worker/src',
  shared: 'packages/shared/src',
};

/**
 * `word:` literals that are not Redis keys: what they are -> file -> patterns. Bound to the file, so
 * the same text used as a key anywhere else is still red. An entry that matches nothing is red too.
 */
const NOT_REDIS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  'owner OTP action: the same words as the ops CLI command': {
    'apps/api/src/common/admin/owner-otp/owner-otp.ts': [
      'order:*',
      'review:credit',
      'payment:reverse',
      'fx:set',
      'ton:wallet-rotated',
    ],
    'apps/api/src/common/admin/owner-otp/owner-otp.issuer.ts': ['fx:set'],
    'apps/api/src/modules/fx-admin/fx-admin.service.ts': ['fx:set'],
    'apps/api/src/modules/orders/admin/hot-wallet-rotation.service.ts': ['ton:wallet-rotated'],
    'apps/api/src/modules/orders/admin/order-quarantine.service.ts': ['order:quarantine'],
    'apps/api/src/modules/orders/admin/order-restore-deliver.service.ts': [
      'order:deliver-restored',
    ],
    'apps/api/src/modules/orders/admin/order-review.service.ts': ['order:resolve'],
    'apps/api/src/modules/payments/review-credit.service.ts': ['review:credit'],
    'apps/api/src/modules/wallet/wallet-admin-reverse.service.ts': ['payment:reverse'],
    'apps/api/src/cli/commands/order-quarantine.command.ts': ['order:quarantine'],
    'apps/api/src/cli/commands/order-restore-deliver.command.ts': ['order:deliver-restored'],
  },
  'ops CLI command (its name is a function argument there)': {
    'apps/api/src/cli/commands/review.commands.ts': ['review:*'],
  },
  'Nest metadata key': {
    'apps/api/src/common/auth/public.decorator.ts': ['ggpin:*'],
    'apps/api/src/common/auth/skip-csrf.decorator.ts': ['ggpin:*'],
    'apps/api/src/common/http/raw-response.decorator.ts': ['ggpin:*'],
    'apps/api/src/modules/admin/common/admin-action.decorator.ts': ['ggpin:*'],
    'apps/api/src/modules/admin/common/admin-public.decorator.ts': ['ggpin:*'],
    'apps/api/src/modules/admin/common/admin-role.decorator.ts': ['ggpin:*'],
  },
  'Postgres advisory lock': {
    'apps/api/src/modules/admin/banners/admin-banner.repository.ts': ['ggpin:*'],
    'apps/api/src/modules/admin/broadcast/admin-broadcast.repository.ts': ['ggpin:*'],
    'apps/api/src/common/admin/codeless-budget.repository.ts': ['admin-codeless:*'],
    'apps/api/src/modules/admin/auth/admin-session.repository.ts': ['admin-sessions:*'],
    'apps/api/src/modules/auth/login-request.repository.ts': ['otp-issue:*'],
    'apps/api/src/modules/admin/users/admin-user-actions.repository.ts': ['ws-family:*'],
    'apps/api/src/modules/auth/web-session.repository.ts': ['ws-family:*'],
    'apps/worker/src/fulfillment/supplier-refund-cap.ts': ['ggpin:*'],
    'apps/worker/src/fulfillment/supplier-spend.ts': ['ggpin:*'],
    'apps/worker/src/ton/ton-duplicate-payload.ts': ['ggpin:*'],
    'packages/shared/src/payments/card-lock.ts': ['bank-feed:security-pause', 'topup-card:*'],
  },
  'bot callback data': {
    'apps/api/src/modules/admin/auth/admin-callbacks.ts': ['ad:', 'ae:'],
    'apps/api/src/modules/telegram/login-keyboards.ts': ['ld:'],
    'apps/api/src/modules/telegram/keyboards.ts': ['lang:*'],
    'packages/shared/src/auth/auth-constants.ts': ['se:'],
  },
  'grammY filter': {
    'apps/api/src/modules/telegram/handlers/login.handler.ts': ['message:contact'],
  },
  'lane name inside the tg-outbox:chat:<id>:lanes value': {
    'apps/api/src/modules/notifications/tg-outbox.slots.ts': ['n:*', 'wc:*'],
  },
  'tail of an adm:dash:* key (DASHBOARD_CACHE_PREFIX goes first)': {
    'apps/api/src/modules/admin/dashboard/admin-dashboard.service.ts': ['range:*'],
  },
  'tally label of a reconcile step': {
    'apps/worker/src/reconcile/orders/held-sweep.step.ts': ['guard:*', 'keep:*', 'payout:*'],
    'apps/worker/src/reconcile/orders/late-facts.step.ts': ['nothing:*', 'wait:*'],
    'apps/worker/src/reconcile/orders/review-sweep.step.ts': ['skip:*'],
  },
  'in-memory log-once mark': {
    'apps/worker/src/reconcile/orders/order-lock-stuck.step.ts': ['ref:*', 'unnamed:*'],
  },
  'error label of the Telegram client': {
    'apps/worker/src/bank-feed/client/mtcute-types.ts': ['rpc:*'],
  },
  'source label of a price row': {
    'packages/shared/src/pricing/live-sources.ts': ['live:*'],
    'packages/shared/src/pricing/price-sources.ts': ['derived:*'],
  },
  'server flag of an OTP binding (the chain head the code was issued for, D-120)': {
    'packages/shared/src/suppliers/supplier-key-confirm.ts': ['supplierKeyHead:?'],
  },
  'evidence reference in an audit row': {
    'packages/shared/src/orders/restore-evidence.ts': ['fragment:?', 'ton:?'],
  },
  'pino time format': {
    'apps/api/src/common/logging/logger-params.ts': ['SYS:*'],
    'apps/worker/src/logging/logger-params.ts': ['SYS:*'],
  },
};
const EXCEPTIONS = Object.values(NOT_REDIS).flatMap((files) =>
  Object.entries(files).flatMap(([file, patterns]) =>
    patterns.map((pattern) => ({ file, pattern })),
  ),
);

interface Literal {
  readonly scope: Scope;
  readonly file: string;
  /** The text; every `${...}` of a template is `?`. */
  readonly text: string;
  /** `name: 'order:show'` in apps/api/src/cli: the name of an ops CLI command. */
  readonly cliName: boolean;
}

/** A text without this holds no literal of KEY_SHAPE: such a file (most of them) is not parsed. */
const MAY_HOLD_KEY = /['"`][A-Za-z][\w.-]*:/;
const KEY_SHAPE = /^(?!https?:)[A-Za-z][\w.-]*:\S*$/;

const inCli = (file: string): boolean => file.startsWith('apps/api/src/cli/');

function textOf(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (!ts.isTemplateExpression(node)) return undefined;
  return node.head.text + node.templateSpans.map((span) => `?${span.literal.text}`).join('');
}

function literalsOf(scope: Scope, file: string, source: string): Literal[] {
  if (!MAY_HOLD_KEY.test(source)) return [];
  const found: Literal[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    const text = textOf(node);
    if (text !== undefined && KEY_SHAPE.test(text)) {
      const { parent } = node;
      const cliName =
        inCli(file) && ts.isPropertyAssignment(parent) && parent.name.getText() === 'name';
      found.push({ scope, file, text, cliName });
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  return found;
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(spec|e2e-spec|test|d)\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

/** The processes that run the file: a key only another process may use is no grant for this one. */
function processesOf(literal: Literal): readonly QueueProcess[] {
  if (literal.scope === 'api') return ['api'];
  if (literal.scope === 'shared') return ['api', 'fulfillment', 'bankfeed'];
  return literal.file.startsWith('apps/worker/src/bank-feed/')
    ? ['bankfeed']
    : ['fulfillment', 'bankfeed'];
}

const granted = (literal: Literal): boolean =>
  REDIS_KEY_OWNERS.some(
    (owner) =>
      redisPatternMatches(owner.pattern, literal.text) &&
      processesOf(literal).some((process) => owner.access[process] !== undefined),
  );

const excepted = (literal: Literal): boolean =>
  EXCEPTIONS.some((e) => e.file === literal.file && redisPatternMatches(e.pattern, literal.text));

/** The literals that are neither a granted key, nor a CLI command, nor a named exception. */
function unclassified(literals: readonly Literal[]): string[] {
  const commands = new Set(literals.filter((l) => l.cliName).map((l) => l.text));
  return literals
    .filter((l) => !granted(l) && !excepted(l) && !(inCli(l.file) && commands.has(l.text)))
    .map((l) => `${l.file}: ${l.text}`);
}

let fileCount = 0;
let all: Literal[] = [];
// Reading ~1 100 files is setup, not under test: 1 s alone, far more beside every other package's
// tests in `npm run verify`, so it has a time budget of its own.
beforeAll(() => {
  all = (Object.keys(ROOTS) as Scope[]).flatMap((scope) => {
    const files = sources(join(ROOT, ROOTS[scope]));
    fileCount += files.length;
    return files
      .map((path) => ({ path, name: relative(ROOT, path).split(sep).join('/') }))
      .filter(({ name }) => name !== 'packages/shared/src/redis-key-owners.ts')
      .flatMap(({ path, name }) => literalsOf(scope, name, readFileSync(path, 'utf8')));
  });
}, 180_000);

describe('every Redis key the code builds is in REDIS_KEY_OWNERS', () => {
  it('reads the sources it should (control)', () => {
    expect(fileCount).toBeGreaterThan(900);
    const seen = all.map((l) => `${l.file}: ${l.text}`);
    expect(seen).toEqual(
      expect.arrayContaining([
        'apps/api/src/modules/admin/auth/admin-login-guard.ts: adm:login-fail:?',
        'apps/api/src/modules/orders/orders.service.ts: rl:order:?',
        'apps/worker/src/fulfillment/order-lock.ts: lock:order:?',
        'packages/shared/src/wallet/cache-keys.ts: wallet:?',
      ]),
    );
  });

  // Red here: add the prefix to REDIS_KEY_OWNERS, deploy/env/redis-users.acl.example and the
  // preflight matrix (deploy/COMPOSE.md "Redis users"), or name it in NOT_REDIS if it is no key.
  it('no key-shaped literal is outside the map and the exceptions', () => {
    expect(unclassified(all)).toEqual([]);
  });

  it('every exception and every granted pattern still matches something in the code', () => {
    const stale = EXCEPTIONS.filter(
      (e) => !all.some((l) => l.file === e.file && redisPatternMatches(e.pattern, l.text)),
    );
    expect(stale).toEqual([]);
    const unused = REDIS_KEY_OWNERS.filter(
      ({ pattern }) => !all.some((l) => redisPatternMatches(pattern, l.text)),
    );
    expect(unused.map((o) => o.pattern)).toEqual([]);
  });

  it('an exception never hides a granted key', () => {
    for (const { sample } of REDIS_KEY_OWNERS) {
      for (const { pattern } of EXCEPTIONS)
        expect(redisPatternMatches(pattern, sample)).toBe(false);
    }
  });
});

describe('the scan itself', () => {
  const scan = (file: string, source: string): string[] =>
    unclassified(literalsOf(file.startsWith('apps/api') ? 'api' : 'worker', file, source));

  it('catches an unknown prefix as a constant, a template and an argument', () => {
    const source = [
      "const A = 'adm:new-gate';",
      'const b = (id: string) => `fresh:${id}:x`;',
      "void client.set('other-thing:1', '1');",
    ].join('\n');
    expect(scan('apps/api/src/x.ts', source)).toEqual([
      'apps/api/src/x.ts: adm:new-gate',
      'apps/api/src/x.ts: fresh:?:x',
      'apps/api/src/x.ts: other-thing:1',
    ]);
  });

  it('catches upper case, underscores and dots too', () => {
    const source = "const a = 'ADM_gate:1'; const b = `loginFail:${id}`; const c = 'v1.lock:x';";
    expect(scan('apps/api/src/x.ts', source)).toEqual([
      'apps/api/src/x.ts: ADM_gate:1',
      'apps/api/src/x.ts: loginFail:?',
      'apps/api/src/x.ts: v1.lock:x',
    ]);
  });

  it('an exception holds only in its own file, a CLI command name only in the CLI', () => {
    const lock = 'const k = `otp-issue:${id}`;';
    expect(scan('apps/api/src/modules/auth/login-request.repository.ts', lock)).toEqual([]);
    expect(scan('apps/api/src/modules/auth/x.ts', lock)).toHaveLength(1);
    const command = "const c = { name: 'order:show' };";
    expect(scan('apps/api/src/cli/x.ts', command)).toEqual([]);
    expect(scan('apps/api/src/x.ts', command)).toHaveLength(1);
  });

  it("catches another process's key", () => {
    const source = 'const k = `rl:order:${id}`;';
    expect(scan('apps/api/src/x.ts', source)).toEqual([]);
    expect(scan('apps/worker/src/x.ts', source)).toHaveLength(1);
    const lock = "const k = 'lock:ton-wallet';";
    expect(scan('apps/worker/src/ton/x.ts', lock)).toEqual([]);
    expect(scan('apps/worker/src/bank-feed/x.ts', lock)).toHaveLength(1);
  });

  it('ignores comments, imports, URLs and plain messages', () => {
    const source = [
      "import x from 'node:fs';",
      '// `adm:in-comment:1`',
      "const m = 'failed: not sent'; const u = 'https://example.com';",
    ].join('\n');
    expect(scan('apps/api/src/x.ts', source)).toEqual([]);
  });
});
