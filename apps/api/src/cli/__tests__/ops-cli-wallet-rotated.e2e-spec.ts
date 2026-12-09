import { randomBytes } from 'node:crypto';
import {
  TON_WALLET_AUDIT_TARGET,
  TON_WALLET_ROTATED_ACTION,
  notifyJobId,
  rotationClosedIds,
  tiyinToSom,
} from '@repo/shared';
import { sentCodeFor } from '../../common/admin/owner-otp/__tests__/owner-otp.testing';
import {
  buildOrdersCatalog,
  type OrdersCatalog,
} from '../../modules/orders/__tests__/orders-e2e.fixtures';
import { closeIncidents, friendlyOf } from './k8-incidents.testing';
import { reviewOrder } from './order-cli.fixtures';
import { ACTOR, useOpsE2e } from './ops-e2e.harness';

// K8 on the real database and Redis: `ton:wallet-rotated` closes the open SENT_ELSEWHERE incidents
// (written by order:resolve, as in production) only for the OWNER CLI with the re-typed wallet and
// the owner's bot code; a wallet that is not this env's TON_WALLET_ADDRESS (the old one), or one
// that signed an incident, is refused before any code is sent. The worker side (nothing signed
// while an incident is open, signing again once closed): ton-sender-compromise.e2e-spec.ts.
// CR M1: every incident a test writes is closed after it (afterEach) unless the CLI closed it, so
// a failing assert never leaves one open for the worker suites on this database.

const hex64 = (): string => randomBytes(32).toString('hex');
const NEW_WALLET = `0:${hex64()}`;
const t = useOpsE2e({ TON_WALLET_ADDRESS: NEW_WALLET });
const REASON = 'new mnemonic, worker.env and api.env set, both restarted';
const WHO = ['--reason', REASON, '--operator', ACTOR.operator];
const SOM = tiyinToSom(550_000n);
let catalog: OrdersCatalog;

/** The incident rows this test wrote (closed in afterEach when still open). */
const written: string[] = [];

beforeAll(async () => {
  catalog = await buildOrdersCatalog(t.db(), randomBytes(4).toString('hex'));
});

afterEach(async () => {
  const closed = new Set((await rotations()).flatMap((row) => rotationClosedIds(row.after)));
  await closeIncidents(
    t.db(),
    written.splice(0).filter((id) => !closed.has(id)),
  );
});

/** A SENT_ELSEWHERE incident through order:resolve (OWNER + code), as the owner writes it. */
async function incident(walletAddress?: string) {
  const userId = await t.user();
  const { orderId, transfer } = await reviewOrder(t.db(), catalog, userId, 'CONSUMED_UNMATCHED', {
    ...(walletAddress === undefined ? {} : { walletAddress }),
  });
  if (transfer === null) throw new Error('no transfer');
  const proof = {
    kind: 'TON_UNMATCHED_RESOLVED',
    transferId: transfer.id,
    finding: 'SENT_ELSEWHERE',
    consumingTxHash: hex64(),
  };
  const argv = ['order:resolve', orderId, '--failed', '--proof', JSON.stringify(proof), ...WHO];
  const target = `order ${orderId} FAILED TON_UNMATCHED_RESOLVED SENT_ELSEWHERE`;
  const done = await t.run(argv, [SOM, t.codeFor(target)]);
  const row = await t.db().auditLog.findFirst({
    where: { targetId: orderId, action: 'ORDER_REVIEW_RESOLVE' },
    select: { id: true },
  });
  if (row !== null) written.push(row.id);
  expect(done.code).toBe(0);
  if (row === null) throw new Error('no incident row');
  return { orderId, transfer, auditId: row.id };
}

const rotations = () =>
  t.db().auditLog.findMany({
    where: { action: TON_WALLET_ROTATED_ACTION, targetType: TON_WALLET_AUDIT_TARGET },
    orderBy: { createdAt: 'asc' },
  });

const rotate = (wallet: string) => ['ton:wallet-rotated', '--new-wallet', wallet, ...WHO];
const target = `wallet ${NEW_WALLET}`;

describe('ton:wallet-rotated (K8)', () => {
  it('the old wallet, another wallet, a bad address: refused before any question or code', async () => {
    const before = (await rotations()).length;
    const open = await incident();
    for (const wallet of [open.transfer.walletAddress, `0:${hex64()}`, 'not-an-address']) {
      const result = await t.run(rotate(wallet), ['should not be asked']);
      expect(result.code).toBe(1);
      expect(result.asked).toEqual([]);
      expect(result.err.join('\n')).toMatch(/refused: VALIDATION_ERROR .*newWallet/);
    }
    expect(await rotations()).toHaveLength(before);
  });

  it('a wrong re-typed wallet sends no code; a wrong code writes nothing; then the owner closes every open incident once', async () => {
    const first = await incident();
    const second = await incident();
    const before = (await rotations()).length;

    const mistyped = await t.run(rotate(NEW_WALLET), [`0:${hex64()}`]);
    expect(mistyped.code).toBe(1);
    expect(mistyped.asked).toHaveLength(1);
    expect(mistyped.err.join('\n')).toContain('"reason":"MISMATCH"');

    const wrongCode = async (): Promise<string> => {
      const code = await sentCodeFor(t.app(), target);
      return code.startsWith('1') ? `2${code.slice(1)}` : `1${code.slice(1)}`;
    };
    const wrong = await t.run(rotate(NEW_WALLET), [NEW_WALLET, wrongCode]);
    expect(wrong.code).toBe(1);
    expect(wrong.err.join('\n')).toContain('OTP_INVALID');
    expect(await rotations()).toHaveLength(before);

    // CR m5: the re-typed wallet may be another spelling of the same address (user-friendly).
    const done = await t.run(rotate(NEW_WALLET), [friendlyOf(NEW_WALLET), t.codeFor(target)]);
    expect(done.err).toEqual([
      'next: order:retry each order held WALLET_COMPROMISED (order:list --status HELD)',
    ]);
    expect(done.code).toBe(0);
    expect(done.out).toContain('applied=true');
    for (const id of [first.auditId, second.auditId]) {
      expect(done.out.join('\n')).toContain(`open incident: audit ${id}`);
    }
    const rows = await rotations();
    expect(rows).toHaveLength(before + 1);
    const row = rows[rows.length - 1];
    expect(row).toMatchObject({
      actorType: 'CLI',
      actorId: null,
      targetId: NEW_WALLET,
      reason: REASON,
      after: {
        newWalletAddress: NEW_WALLET,
        operator: ACTOR.operator,
        otpVerified: true,
        actor: { type: 'CLI', role: 'OWNER' },
      },
    });
    expect(rotationClosedIds(row?.after)).toEqual(
      expect.arrayContaining([first.auditId, second.auditId]),
    );
    const alert = notifyJobId({ kind: 'OWNER_ALERT', alert: 'adminAction', refId: row?.id ?? '' });
    expect(await t.notifyJob(alert)).toBeDefined();

    // Nothing open any more: a re-run asks nothing and writes nothing.
    const again = await t.run(rotate(NEW_WALLET));
    expect(again.code).toBe(0);
    expect(again.asked).toEqual([]);
    expect(again.out).toContain('applied=false');
    expect(await rotations()).toHaveLength(before + 1);
  });

  it('a wallet that signed an incident is never the new one, even when the env names it', async () => {
    const own = await incident(NEW_WALLET);
    const before = (await rotations()).length;
    const refused = await t.run(rotate(NEW_WALLET), ['should not be asked']);
    expect(refused.code).toBe(1);
    expect(refused.asked).toEqual([]);
    expect(refused.err.join('\n')).toContain('COMPROMISED_WALLET');
    expect(await rotations()).toHaveLength(before);
    expect(written).toContain(own.auditId); // closed by afterEach, never by the CLI
  });
});
