import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  orderRelations,
  scanMigrationSql,
  scanSource,
  type CallSite,
  type ScanResult,
} from './__tests__/order-write-scan.js';

// 9-B CR #3 / SA-6 (D-70 Q6), the static half: an order never commits FAILED or CANCELLED without
// its refund in the same transaction. Every writer of `Order.status` in production code is listed
// here; a new call site that can move an order to FAILED or CANCELLED (or one whose target this
// scan cannot read) fails the test until it is reviewed and added with its refund proof. The
// behaviour half is `packages/db/test/terminal-refund-invariant.e2e.test.ts`. The scanner reads the
// syntax tree (`__tests__/order-write-scan.ts`; 9B-M CR #1 / SA F2: the old comment regex let a
// `// … /*` comment swallow real code).
//
// A heuristic against ACCIDENTAL writes, not an adversarial guarantee (9B-M round 4): the real
// guarantee is the DB trigger of p9 S10 (owner, 2026-11-29); see the scanner's header.

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SOURCE_ROOTS = ['apps/api/src', 'apps/worker/src', 'packages/db/src', 'packages/shared/src'];
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'generated', '__tests__']);
// Production code in every extension tsc or node runs (9B-M round 3 SA L-1): .ts .mts .cts .js ….
const SOURCE_FILE = /\.[cm]?[jt]s$/;
const TEST_FILE = /\.(test|spec|e2e-spec)\.[cm]?[jt]s$/;
const DECLARATION_FILE = /\.d\.[cm]?ts$/;
const RELATIONS = orderRelations(
  readFileSync(join(ROOT, 'packages/db/prisma/schema.prisma'), 'utf8'),
);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return SKIPPED_DIRS.has(name) ? [] : sourceFiles(path);
    return SOURCE_FILE.test(name) && !TEST_FILE.test(name) && !DECLARATION_FILE.test(name)
      ? [path]
      : [];
  });
}

const SCANS: ScanResult[] = SOURCE_ROOTS.flatMap((root) => sourceFiles(join(ROOT, root))).map(
  (path) =>
    scanSource(relative(ROOT, path).split(sep).join('/'), readFileSync(path, 'utf8'), RELATIONS),
);
const CALLS = SCANS.flatMap((s) => s.calls);

// Round 4 CR #6: DB routines in the migrations (a trigger or function writing Order at run time).
const MIGRATIONS = join(ROOT, 'packages/db/prisma/migrations');
const MIGRATION_FILES = readdirSync(MIGRATIONS)
  .map((dir) => join(MIGRATIONS, dir, 'migration.sql'))
  .filter((path) => statSync(join(path, '..')).isDirectory());
const ROUTINE_WRITES = MIGRATION_FILES.flatMap((path) =>
  scanMigrationSql(relative(ROOT, path).split(sep).join('/'), readFileSync(path, 'utf8')),
);

const TERMINAL = new Set(['FAILED', 'CANCELLED']);
const key = (c: CallSite) => `${c.file} ${c.fn} ${c.writer} -> ${c.to}`;

/**
 * The reviewed sites that may write FAILED/CANCELLED or whose target is not a literal, and why each
 * one is safe. CANCELLED has no writer at all today (admin cancel is not built yet).
 */
const REVIEWED: Readonly<Record<string, (body: string) => boolean>> = {
  // PROCESSING|HELD -> FAILED, then refundFailedOrder in the same transaction.
  'packages/db/src/orders/order-refund.ts failAndRefundOrder transitionOrder -> FAILED': (body) =>
    /transitionOrder\(tx,[\s\S]*to: 'FAILED'[\s\S]*return refundFailedOrder\(tx, input\)/.test(
      body,
    ),
  // NEEDS_REVIEW -> DELIVERED | FAILED; FAILED is refunded right after, same transaction.
  'packages/db/src/orders/needs-review-resolve.ts resolveNeedsReviewAt applyTransition -> dynamic':
    (body) => /to === 'FAILED'\s*\?\s*await refundFailedOrderWith\(\s*tx,/.test(body),
  // The public wrapper itself: it passes its own input on (its callers are what this test lists).
  'packages/db/src/orders/order-transition.ts transitionOrder applyTransition -> dynamic': (body) =>
    /return applyTransition\(tx, input\)/.test(body),
  // PAID -> QUEUED or QUEUED -> PROCESSING only.
  'apps/worker/src/fulfillment/order-state.repository.ts advance transitionOrder -> dynamic': (
    body,
  ) => /const to = from === 'PAID' \? 'QUEUED' : 'PROCESSING';/.test(body),
};

/**
 * Places where a member named `order` leaves plain sight but is a record or a type, not the Prisma
 * delegate (9B-M round 3 CR #2: the scan flags every such use, whatever the receiver is called).
 * Each is the scan's `unknown` entry without its line number, once per site: a new site, a second
 * site with the same text, or a stale entry all fail the test until reviewed.
 */
const REVIEWED_NOT_DELEGATE: Readonly<Record<string, string>> = {
  "apps/api/src/cli/order-view.ts a type of the Order delegate `OrderShow['order']`":
    'OrderShow is the admin read DTO (order-admin-read.service); its order is a plain object',
  "apps/api/src/modules/notifications/order-notify.renderer.ts a type of the Order delegate `NotifySourcesRepository['order']`":
    'the type of the repository read method order(orderId)',
  'apps/worker/src/ton/ton-late-other.ts the Order delegate passed as a value `rows.order`':
    'LateRows.order, the order row read under lock earlier in the function',
  'apps/worker/src/ton/ton-outcome.repository.ts the Order delegate passed as a value `row.attempt?.order`':
    'the order relation selected on the attempt row just above',
  // Round 4 CR #2 (aliases are matched by name per file, so a same-named row variable counts too):
  'apps/api/src/modules/notifications/fulfillment-alert.renderer.ts an alias of the Order delegate passed as a value `order`':
    'the name `order` is bound to transfer.attempt?.order (a selected row); the use is the row from sources.order(orderId)',
  'apps/worker/src/reconcile/orders/held-sweep.step.ts an alias of the Order delegate passed as a value `order`':
    'const { order } = look: the held-order read model from sources.heldOrder',
  'apps/worker/src/ton/ton-transfer.repository.ts an alias of the Order delegate passed as a value `order`':
    'request.order: the StoreRequest order context ({ orderId, attemptId } or null)',
  'packages/shared/src/admin/admin-permission-checks.ts the Order delegate passed as a value `input.order`':
    'AdminOrderContext, the permission input (packages/shared has no Prisma client)',
};
const withoutLine = (entry: string) => entry.replace(/^(\S+):\d+ /, '$1 ');

describe('FAILED / CANCELLED are never committed without the refund (CR #3, SA-6)', () => {
  it('finds the order status writers at all (the scan is not blind)', () => {
    expect(CALLS.length).toBeGreaterThanOrEqual(10);
    expect(CALLS.some((c) => c.to === 'DELIVERED')).toBe(true);
    expect([...RELATIONS].sort()).toEqual(['order', 'orders', 'usedOrder']);
  });

  it('every call that may move an order to FAILED / CANCELLED is a reviewed one, with its refund in the same transaction', () => {
    const risky = CALLS.filter((c) => TERMINAL.has(c.to) || c.to === 'dynamic');
    expect(risky.map(key).sort()).toEqual(Object.keys(REVIEWED).sort());
    for (const call of risky) {
      const proof = REVIEWED[key(call)];
      expect(proof?.(call.body), key(call)).toBe(true);
    }
  });

  it('no production code writes Order.status except the transition core and the PAID creation', () => {
    expect(SCANS.flatMap((s) => s.writes).sort()).toEqual([
      "apps/api/src/modules/orders/orders.repository.ts create status='PAID'",
      // The spread only sets or clears statusReason (read the call before changing this line).
      'packages/db/src/orders/order-transition-core.ts updateMany status=input.to|<spread>',
    ]);
  });

  it('nothing the scan cannot read (fail-closed: a computed delegate, a writer as a value, SQL it cannot parse)', () => {
    const unknown = SCANS.flatMap((s) => s.unknown);
    expect(unknown.map(withoutLine).sort()).toEqual(Object.keys(REVIEWED_NOT_DELEGATE).sort());
  });
});

describe('no DB routine writes Order behind the code (round 4 CR #6)', () => {
  it('reads the migrations at all', () => {
    expect(MIGRATION_FILES.length).toBeGreaterThanOrEqual(20);
  });

  it('no function, procedure or rule writes Order, assigns NEW.status or runs dynamic SQL', () => {
    // A routine that must do so is reviewed here by name, with why it keeps the refund invariant.
    expect(ROUTINE_WRITES).toEqual([]);
  });
});
