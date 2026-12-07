import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { deliverQuarantinedOrder, quarantineOrderAfterRestore, type Prisma } from '../src/index';
import { db } from './client';
import { paidOrder } from './order-fixtures';
import { QUARANTINE_OPERATOR, quarantineNow } from './quarantine-fixtures';

// Review B1 / M1 (owner 2026-12-04): the restore quarantine and the restore delivery under the
// PRODUCTION privileges. Every GRANT and every row-level policy of deploy/postgres/grants.sql is
// applied inside the test's transaction to three fresh roles standing for ggpin_api,
// ggpin_fulfillment and ggpin_bankfeed (CREATE ROLE, GRANT, ENABLE ROW LEVEL SECURITY and CREATE
// POLICY are transactional), then `SET LOCAL ROLE` runs the work as one of them, `SET CONSTRAINTS
// ALL IMMEDIATE` fires the commit-time checks, and the transaction always rolls back.

type Tx = Prisma.TransactionClient;
const GRANTS = readFileSync(
  fileURLToPath(new URL('../../../deploy/postgres/grants.sql', import.meta.url)),
  'utf8',
);
const ROLLBACK = 'rollback-on-purpose';
const RUNTIME = ['api', 'fulfillment', 'bankfeed'] as const;
type Runtime = (typeof RUNTIME)[number];
let seq = 0;

/** grants.sql's GRANT and CREATE POLICY statements, for these role names. */
function productionPrivileges(roles: Record<Runtime, string>, suffix: string): string[] {
  const rename = (sql: string) =>
    RUNTIME.reduce((text, r) => text.replace(new RegExp(`\\bggpin_${r}\\b`, 'g'), roles[r]), sql);
  const grants = [...GRANTS.matchAll(/^GRANT [\s\S]*?;/gm)].map((m) => rename(m[0]));
  const policies = [...GRANTS.matchAll(/^CREATE POLICY (\w+) ([\s\S]*?);/gm)].map((m) =>
    rename(`CREATE POLICY ${m[1] ?? ''}_${suffix} ${m[2] ?? ''};`),
  );
  const rls = [...GRANTS.matchAll(/^ALTER TABLE "\w+" ENABLE ROW LEVEL SECURITY;/gm)].map(
    (m) => m[0],
  );
  return [...grants, ...rls, ...policies];
}

/** `work` as the production `role`; the error it ended with (commit-time checks included), or undefined. */
async function asRole(role: Runtime, work: (tx: Tx) => Promise<unknown>): Promise<unknown> {
  const tag = `${String(process.pid)}_${String(++seq)}`;
  const roles = {
    api: `ggpin_e2e_api_${tag}`,
    fulfillment: `ggpin_e2e_ful_${tag}`,
    bankfeed: `ggpin_e2e_bf_${tag}`,
  };
  const outcome = await db
    .$transaction(
      async (tx) => {
        for (const name of Object.values(roles))
          await tx.$executeRawUnsafe(`CREATE ROLE ${name} NOLOGIN`);
        for (const statement of productionPrivileges(roles, tag))
          await tx.$executeRawUnsafe(statement);
        await tx.$executeRawUnsafe(`SET LOCAL ROLE ${roles[role]}`);
        const error: unknown = await work(tx)
          .then(() => tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE'))
          .then(
            () => undefined,
            (e: unknown) => e,
          );
        throw error instanceof Error ? error : new Error(ROLLBACK);
      },
      { timeout: 30_000 },
    )
    .then(
      () => new Error('the transaction committed'),
      (e: unknown) => e,
    );
  return outcome instanceof Error && outcome.message === ROLLBACK ? undefined : outcome;
}

const quarantineAs = (role: Runtime, orderId: string) =>
  asRole(role, (tx) =>
    quarantineOrderAfterRestore(tx, {
      orderId,
      operator: QUARANTINE_OPERATOR,
      reason: 'restored from the 03:00 dump',
      before: null,
    }),
  );

const deliverAs = (role: Runtime, orderId: string) =>
  asRole(role, (tx) =>
    deliverQuarantinedOrder(tx, {
      orderId,
      evidence: { kind: 'FRAGMENT', ref: `req-${String(process.pid)}-${String(++seq)}` },
      operator: QUARANTINE_OPERATOR,
      reason: 'Fragment shows it delivered',
    }),
  );

const failure = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

describe('restore quarantine and delivery under the production roles (B1)', () => {
  it('the parsed grants.sql carries the attempt policies (the test reads the real file)', () => {
    const statements = productionPrivileges({ api: 'a', fulfillment: 'f', bankfeed: 'b' }, 'x');
    expect(
      statements.some(
        (s) => s.includes('attempt_insert_api_x') && s.includes("'RESTORE_EVIDENCE'"),
      ),
    ).toBe(true);
    expect(statements).toContain('ALTER TABLE "FulfillmentAttempt" ENABLE ROW LEVEL SECURITY;');
  });

  it('ggpin_api (the ops CLI) quarantines and delivers', async () => {
    const paid = await paidOrder('QUEUED');
    expect(failure(await quarantineAs('api', paid.order.id))).toBe('undefined');
    const parked = await paidOrder('PAID');
    await quarantineNow(parked.order.id);
    expect(failure(await deliverAs('api', parked.order.id))).toBe('undefined');
  });

  it('ggpin_api inserts no other attempt than RESTORE_EVIDENCE', async () => {
    const { order } = await paidOrder('PROCESSING');
    const error = await asRole('api', (tx) =>
      tx.fulfillmentAttempt.create({
        data: {
          orderId: order.id,
          attemptNo: 1,
          adapter: 'FRAGMENT',
          status: 'SENDING',
          request: {},
        },
      }),
    );
    expect(failure(error)).toContain('row-level security');
  });

  it('ggpin_fulfillment can neither quarantine nor deliver (the audit rows and the attempt are refused)', async () => {
    const paid = await paidOrder('QUEUED');
    expect(failure(await quarantineAs('fulfillment', paid.order.id))).toContain(
      'row-level security',
    );
    const parked = await paidOrder('PAID');
    await quarantineNow(parked.order.id);
    expect(failure(await deliverAs('fulfillment', parked.order.id))).toContain(
      'row-level security',
    );
  });

  it('M1: ggpin_fulfillment cannot take the reason off a quarantined order', async () => {
    const parked = await paidOrder('HELD');
    await quarantineNow(parked.order.id);
    for (const statusReason of [null, 'CONFIRM_TIMEOUT'] as const) {
      const error = await asRole('fulfillment', (tx) =>
        tx.order.update({ where: { id: parked.order.id }, data: { statusReason } }),
      );
      expect(failure(error)).toContain('not changed while the status stays');
    }
  });
});
