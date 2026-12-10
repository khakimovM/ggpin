import { signErrorResult } from '../ton-sign-errors';

// The signing transaction's error map (ton-sign-errors.ts, extracted from the repository for
// K8 SA L1): each known error is its own "nothing signed" answer; 55P03 (the K8 incident lock
// not had in time) is K8_LOCK_BUSY, not the generic BUSY; anything else is null (rethrown).

/** The shape Prisma 7 with the pg driver adapter throws for a server error (recorded in the api). */
const adapterError = (originalCode: string): Error =>
  Object.assign(new Error('raw query failed'), {
    code: 'P2010',
    meta: { driverAdapterError: { cause: { kind: 'postgres', originalCode } } },
  });

describe('signErrorResult', () => {
  it('55P03 (K8 lock wait ran out) is K8_LOCK_BUSY, also wrapped in a cause', () => {
    expect(signErrorResult(adapterError('55P03'))).toEqual({ kind: 'K8_LOCK_BUSY' });
    expect(signErrorResult(new Error('outer', { cause: { code: '55P03' } }))).toEqual({
      kind: 'K8_LOCK_BUSY',
    });
  });

  it('a guard refusal (GG001) is STOPPED GUARD_REFUSED', () => {
    expect(signErrorResult(adapterError('GG001'))).toEqual({
      kind: 'STOPPED',
      reason: 'GUARD_REFUSED',
    });
  });

  it('a unique violation: the payload index is DUPLICATE_PAYLOAD, any other the fence BUSY', () => {
    expect(signErrorResult({ code: 'P2002', meta: { target: ['payloadHash'] } })).toEqual({
      kind: 'DUPLICATE_PAYLOAD',
    });
    expect(
      signErrorResult({ code: 'P2002', meta: { target: ['walletAddress', 'seqno'] } }),
    ).toEqual({ kind: 'BUSY' });
  });

  it('anything else is not known: null, so the caller rethrows', () => {
    for (const code of ['40P01', '57014', '08006']) {
      expect(signErrorResult(adapterError(code))).toBeNull();
    }
    expect(signErrorResult(new Error('boom'))).toBeNull();
    expect(signErrorResult(null)).toBeNull();
  });
});
