import type { OwnerOtpVerifier } from '../../../../common/admin/owner-otp/owner-otp.verifier';
import { cliChannelForCliModule, type OperatorChannel } from '../operator-channel';
import type { OrderQuarantineRepository, RestoreOrderRow } from '../order-quarantine.repository';
import { OrderRestoreDeliverService } from '../order-restore-deliver.service';

// order:deliver-after-restore around its one transaction (owner 2026-12-04): CLI channel only,
// valid evidence, a quarantined order, the owner's code always (bound to total, order, evidence).

const ORDER = 'ckorder0000000000000000001';
const HASH = 'ab'.repeat(32);
const OTP = { challengeId: 'a'.repeat(32), code: '123456' };
const BASE = { orderId: ORDER, reason: 'Fragment shows it delivered', operator: 'aziz' };

const quarantinedRow = (over: Partial<RestoreOrderRow> = {}): RestoreOrderRow => ({
  id: ORDER,
  number: 7,
  status: 'NEEDS_REVIEW',
  statusReason: 'RESTORE_QUARANTINE',
  priceTiyin: 550_000n,
  discountTiyin: 50_000n,
  deliveredByEvidence: false,
  ...over,
});

function serviceWith(row: RestoreOrderRow | null, channel: unknown = cliChannelForCliModule()) {
  const deliver = jest.fn((_tx: unknown, input: { orderId: string }) =>
    Promise.resolve({ applied: true, orderId: input.orderId, attemptId: 'at1', auditId: 'au1' }),
  );
  const restoreOrder = jest.fn(() => Promise.resolve(row));
  const repo = {
    transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn({}),
    restoreOrder,
    deliver,
  };
  const verify = jest.fn(() => Promise.resolve());
  const service = new OrderRestoreDeliverService(
    repo as unknown as OrderQuarantineRepository,
    { verify } as unknown as OwnerOtpVerifier,
    channel as OperatorChannel,
  );
  return { service, deliver, verify, restoreOrder };
}

describe('OrderRestoreDeliverService', () => {
  it('delivers with the code bound to the total, the order and the normalized evidence', async () => {
    const { service, deliver, verify, restoreOrder } = serviceWith(quarantinedRow());
    const done = await service.deliver({
      ...BASE,
      tonTx: HASH.toUpperCase(),
      confirmAmountTiyin: 500_000n,
      otp: OTP,
    });
    expect(done).toEqual({ applied: true, orderId: ORDER, attemptId: 'at1', auditId: 'au1' });
    expect(restoreOrder).toHaveBeenCalledWith(ORDER, `ton:${HASH}`);
    expect(verify).toHaveBeenCalledWith(OTP, {
      action: 'order:deliver-restored',
      amountTiyin: 500_000n,
      target: `order ${ORDER} restore-deliver`,
      flags: `ton:${HASH}`,
    });
    expect(deliver.mock.calls[0]?.[1]).toMatchObject({
      evidence: { kind: 'TON_TX', txHash: HASH },
      operator: { type: 'CLI', id: 'aziz', otpVerified: true },
    });
  });

  it('a re-run with the same evidence: nothing asked, nothing written', async () => {
    const { service, deliver, verify } = serviceWith(
      quarantinedRow({ status: 'DELIVERED', statusReason: null, deliveredByEvidence: true }),
    );
    await expect(service.deliver({ ...BASE, tonTx: HASH })).resolves.toMatchObject({
      applied: false,
    });
    expect(verify).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('refuses before the code: bad or double evidence, a missing order, an order not quarantined', async () => {
    const { service } = serviceWith(quarantinedRow());
    for (const evidence of [{}, { tonTx: 'xyz' }, { tonTx: HASH, fragmentRef: 'req-1234' }]) {
      await expect(service.preview({ orderId: ORDER, ...evidence })).rejects.toMatchObject({
        details: { field: 'evidence', reason: 'INVALID_EVIDENCE' },
      });
    }
    await expect(
      serviceWith(null).service.preview({ orderId: ORDER, tonTx: HASH }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    for (const row of [
      quarantinedRow({ statusReason: 'CONFIRM_TIMEOUT' }),
      quarantinedRow({ status: 'DELIVERED', statusReason: null }),
    ]) {
      const { service: s, verify } = serviceWith(row);
      await expect(
        s.deliver({ ...BASE, tonTx: HASH, confirmAmountTiyin: 500_000n, otp: OTP }),
      ).rejects.toMatchObject({ details: { field: 'order', reason: 'NOT_QUARANTINED' } });
      expect(verify).not.toHaveBeenCalled();
    }
  });

  it('no code, or another amount than the total: refused, nothing written', async () => {
    const { service, deliver, verify } = serviceWith(quarantinedRow());
    await expect(service.deliver({ ...BASE, fragmentRef: 'req-1234' })).rejects.toMatchObject({
      details: { field: 'otp', reason: 'OTP_REQUIRED' },
    });
    await expect(
      service.deliver({ ...BASE, fragmentRef: 'req-1234', confirmAmountTiyin: 550_000n, otp: OTP }),
    ).rejects.toMatchObject({ details: { field: 'confirmAmountTiyin' } });
    expect(verify).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('not the CLI channel: OWNER_REQUIRED before any row is read', async () => {
    const { service, restoreOrder } = serviceWith(quarantinedRow(), Object.freeze({ kind: 'CLI' }));
    await expect(service.preview({ orderId: ORDER, tonTx: HASH })).rejects.toMatchObject({
      details: { field: 'actor', reason: 'OWNER_REQUIRED' },
    });
    expect(restoreOrder).not.toHaveBeenCalled();
  });
});
