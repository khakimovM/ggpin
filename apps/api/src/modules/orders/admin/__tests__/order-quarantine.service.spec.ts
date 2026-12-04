import type { OwnerOtpVerifier } from '../../../../common/admin/owner-otp/owner-otp.verifier';
import { cliChannelForCliModule, type OperatorChannel } from '../operator-channel';
import type { OrderQuarantineRepository, QuarantineScopeRow } from '../order-quarantine.repository';
import type { WorkerLiveness } from '../worker-liveness';
import {
  OrderQuarantineService,
  quarantineTxOptions,
  scopeIdsHash,
} from '../order-quarantine.service';

// order:quarantine-after-restore, the rules around the one transaction (owner 2026-12-04): the CLI
// channel only, the owner's code always (bound to the sum, the --before bound and the count), the
// set read again under the locks must be the confirmed one, and an empty scope writes nothing.

const row = (
  id: string,
  status: QuarantineScopeRow['status'],
  price: bigint,
): QuarantineScopeRow => ({
  id,
  number: 1,
  status,
  priceTiyin: price,
  discountTiyin: 0n,
});

const OTP = { challengeId: 'a'.repeat(32), code: '123456' };
const BASE = { reason: 'restored from the 03:00 dump', operator: 'aziz', osUser: 'ops' };

function serviceWith(
  previewRows: QuarantineScopeRow[],
  lockedRows: QuarantineScopeRow[] = previewRows,
  channel: unknown = cliChannelForCliModule(),
  outside = 0,
) {
  const scope = jest.fn((_before: Date | null, tx?: unknown) =>
    Promise.resolve(tx === undefined ? previewRows : lockedRows),
  );
  const quarantine = jest.fn((_tx: unknown, input: { orderId: string }) =>
    Promise.resolve({
      orderId: input.orderId,
      from: 'PAID' as const,
      auditId: `audit-${input.orderId}`,
      eventId: 'e1',
    }),
  );
  const lockOrders = jest.fn(() => Promise.resolve());
  const repo = {
    transaction: jest.fn(<T>(fn: (tx: unknown) => Promise<T>, _options?: unknown) =>
      fn({ tx: true }),
    ),
    outsideScope: jest.fn(() => Promise.resolve(outside)),
    scope,
    lockOrders,
    quarantine,
  };
  const verify = jest.fn(() => Promise.resolve());
  const assertStopped = jest.fn(() => Promise.resolve());
  const service = new OrderQuarantineService(
    repo as unknown as OrderQuarantineRepository,
    { verify } as unknown as OwnerOtpVerifier,
    channel as OperatorChannel,
    { assertStopped } as unknown as WorkerLiveness,
  );
  return { service, scope, quarantine, lockOrders, verify, repo, assertStopped };
}

describe('OrderQuarantineService', () => {
  it('quarantines the whole confirmed set in one transaction, as the owner CLI with a verified code', async () => {
    const rows = [row('o1', 'PAID', 100n), row('o2', 'PROCESSING', 250n)];
    const { service, quarantine, verify, lockOrders } = serviceWith(rows);
    const done = await service.quarantine({ ...BASE, confirmAmountTiyin: 350n, otp: OTP });
    expect(done).toMatchObject({ applied: true, count: 2 });
    expect(verify).toHaveBeenCalledWith(OTP, {
      action: 'order:quarantine',
      amountTiyin: 350n,
      target: 'restore-quarantine before=-',
      flags: `count=2 ids=${scopeIdsHash(['o2', 'o1'])} outside=0`,
    });
    expect(lockOrders).toHaveBeenCalledWith({ tx: true }, ['o1', 'o2']);
    expect(quarantine.mock.calls.map((c) => c[1])).toEqual([
      expect.objectContaining({
        orderId: 'o1',
        reason: BASE.reason,
        before: null,
        operator: { type: 'CLI', id: 'aziz', ip: null, osUser: 'ops', otpVerified: true },
      }),
      expect.objectContaining({ orderId: 'o2' }),
    ]);
  });

  it('nothing in scope (a re-run): no code needed, nothing written', async () => {
    const { service, quarantine, verify } = serviceWith([]);
    await expect(service.quarantine(BASE)).resolves.toEqual({
      applied: false,
      count: 0,
      orders: [],
    });
    expect(verify).not.toHaveBeenCalled();
    expect(quarantine).not.toHaveBeenCalled();
  });

  it('no code, or another amount than the sum: refused before the code is checked', async () => {
    const { service, quarantine, verify } = serviceWith([row('o1', 'HELD', 100n)]);
    await expect(service.quarantine({ ...BASE, confirmAmountTiyin: 100n })).rejects.toMatchObject({
      details: { field: 'otp', reason: 'OTP_REQUIRED' },
    });
    await expect(
      service.quarantine({ ...BASE, confirmAmountTiyin: 99n, otp: OTP }),
    ).rejects.toMatchObject({ details: { field: 'confirmAmountTiyin' } });
    expect(verify).not.toHaveBeenCalled();
    expect(quarantine).not.toHaveBeenCalled();
  });

  it.each([
    ['one more order', [row('o1', 'PAID', 100n), row('o9', 'PAID', 1n)]],
    ['one order less', []],
    ['another total', [row('o1', 'PAID', 101n)]],
    ['another status (SA L-2)', [row('o1', 'QUEUED', 100n)]],
  ])('the set changed under the locks (%s): SCOPE_CHANGED, nothing written', async (_l, locked) => {
    const { service, quarantine } = serviceWith([row('o1', 'PAID', 100n)], locked);
    await expect(
      service.quarantine({ ...BASE, confirmAmountTiyin: 100n, otp: OTP }),
    ).rejects.toMatchObject({ details: { field: 'orders', reason: 'SCOPE_CHANGED' } });
    expect(quarantine).not.toHaveBeenCalled();
  });

  it('binds --before into the code and refuses an instant without an offset', async () => {
    const { service, verify, scope } = serviceWith([row('o1', 'QUEUED', 100n)]);
    await service.quarantine({
      ...BASE,
      before: '2026-12-04T03:00:00+05:00',
      confirmAmountTiyin: 100n,
      otp: OTP,
    });
    expect(scope.mock.calls[0]?.[0]).toEqual(new Date('2026-12-03T22:00:00.000Z'));
    expect(verify).toHaveBeenCalledWith(
      OTP,
      expect.objectContaining({ target: 'restore-quarantine before=2026-12-03T22:00:00.000Z' }),
    );
    for (const before of [
      '2026-12-04T03:00:00',
      '2026-12-04',
      'yesterday',
      '2026-13-40T03:00:00Z',
    ]) {
      await expect(service.preview({ before })).rejects.toMatchObject({
        details: { field: 'before' },
      });
    }
  });

  it('not the CLI channel (a look-alike): OWNER_REQUIRED before any row is read', async () => {
    const { service, scope } = serviceWith(
      [row('o1', 'PAID', 100n)],
      undefined,
      Object.freeze({ kind: 'CLI' }),
    );
    await expect(service.preview({})).rejects.toMatchObject({
      details: { field: 'actor', reason: 'OWNER_REQUIRED' },
    });
    expect(scope).not.toHaveBeenCalled();
  });

  it('security audit M-2: a running (or unknown) worker refuses before any row is read or code checked', async () => {
    for (const reason of ['WORKER_RUNNING', 'WORKER_STATE_UNKNOWN']) {
      const { service, scope, verify, quarantine, assertStopped } = serviceWith([
        row('o1', 'PAID', 100n),
      ]);
      assertStopped.mockRejectedValue(Object.assign(new Error(reason), { details: { reason } }));
      await expect(service.preview({})).rejects.toMatchObject({ details: { reason } });
      await expect(
        service.quarantine({ ...BASE, confirmAmountTiyin: 100n, otp: OTP }),
      ).rejects.toMatchObject({ details: { reason } });
      expect(scope).not.toHaveBeenCalled();
      expect(verify).not.toHaveBeenCalled();
      expect(quarantine).not.toHaveBeenCalled();
    }
  });

  it('M2: the transaction limit grows with the count and is passed to Prisma', async () => {
    expect(quarantineTxOptions(0)).toEqual({ maxWait: 10_000, timeout: 15_000 });
    expect(quarantineTxOptions(500).timeout).toBe(45_000);
    const rows = [row('o1', 'PAID', 100n)];
    const { service, repo } = serviceWith(rows);
    await service.quarantine({ ...BASE, confirmAmountTiyin: 100n, otp: OTP });
    expect(repo.transaction.mock.calls[0]?.[1]).toEqual(quarantineTxOptions(1));
  });

  it('m1 / m2: the code is bound to the sorted ids and to the open orders left outside --before', async () => {
    expect(scopeIdsHash(['b', 'a'])).toBe(scopeIdsHash(['a', 'b']));
    expect(scopeIdsHash(['a', 'b'])).not.toBe(scopeIdsHash(['a', 'c']));
    const { service, verify } = serviceWith([row('o1', 'HELD', 100n)], undefined, undefined, 3);
    const p = await service.preview({ before: '2026-12-04T03:00:00Z' });
    expect(p.outsideCount).toBe(3);
    await service.quarantine({
      ...BASE,
      before: '2026-12-04T03:00:00Z',
      confirmAmountTiyin: 100n,
      otp: OTP,
    });
    expect(verify).toHaveBeenCalledWith(
      OTP,
      expect.objectContaining({ flags: `count=1 ids=${scopeIdsHash(['o1'])} outside=3` }),
    );
    // Without --before nothing is outside (the count is not even read).
    expect(
      (await serviceWith([row('o1', 'HELD', 100n)], undefined, undefined, 9).service.preview({}))
        .outsideCount,
    ).toBe(0);
  });
});
