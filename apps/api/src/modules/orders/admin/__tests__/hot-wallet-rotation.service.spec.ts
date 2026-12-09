import type { OwnerOtpVerifier } from '../../../../common/admin/owner-otp/owner-otp.verifier';
import type { AppConfig } from '../../../../config/config.module';
import type { OrderAdminEffects } from '../order-admin-effects';
import { cliChannelForCliModule, type OperatorChannel } from '../operator-channel';
import type {
  CompromiseState,
  TonWalletRotationRepository,
  WalletIncident,
} from '../hot-wallet-rotation.repository';
import { TonWalletRotationService } from '../hot-wallet-rotation.service';

// ton:wallet-rotated (K8) around its one transaction: owner CLI channel only, a real reason, the
// configured new wallet that signed no incident, re-typed, and the owner's code bound to the
// wallet and the exact incident rows; a set that moved after the code was sent is refused.

const NEW = `0:${'a'.repeat(64)}`;
const OLD = `0:${'b'.repeat(64)}`;
const OTP = { challengeId: 'c'.repeat(32), code: '123456' };
const REASON = 'new mnemonic, both env files set, restarted';
const incident = (auditId: string): WalletIncident => ({
  auditId,
  orderId: `order-${auditId}`,
  transferId: `transfer-${auditId}`,
  walletAddress: OLD,
});
const stateOf = (ids: readonly string[], wallets = [OLD]): CompromiseState => ({
  open: ids.map(incident),
  compromisedWallets: new Set(wallets),
});

function serviceWith(
  states: readonly CompromiseState[],
  options: { channel?: unknown; configured?: string } = {},
) {
  let reads = 0;
  const state = jest.fn(() => {
    const next = states[Math.min(reads, states.length - 1)];
    reads += 1;
    return Promise.resolve(next);
  });
  const createRotation = jest.fn(() => Promise.resolve({ id: 'rotation1' }));
  const repo = {
    transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn({}),
    lockRotation: jest.fn(() => Promise.resolve()),
    state,
    createRotation,
  };
  const verify = jest.fn(() => Promise.resolve());
  const adminAction = jest.fn(() => Promise.resolve(true));
  const config = { TON_WALLET_ADDRESS: 'configured' in options ? options.configured : NEW };
  const service = new TonWalletRotationService(
    repo as unknown as TonWalletRotationRepository,
    { verify } as unknown as OwnerOtpVerifier,
    { adminAction } as unknown as OrderAdminEffects,
    config as unknown as AppConfig,
    (options.channel ?? cliChannelForCliModule()) as OperatorChannel,
  );
  return { service, verify, createRotation, adminAction };
}

const input = (over: Record<string, unknown> = {}) => ({
  newWallet: NEW,
  confirmWallet: NEW,
  otp: OTP,
  reason: REASON,
  operator: 'aziz',
  ...over,
});

const refusal = (field: string, reason: string) =>
  expect.objectContaining({ code: 'VALIDATION_ERROR', details: { field, reason } }) as unknown;

describe('TonWalletRotationService (K8)', () => {
  it('closes every open incident with the code bound to the wallet and the sorted rows', async () => {
    const { service, verify, createRotation, adminAction } = serviceWith([stateOf(['b2', 'a1'])]);
    await expect(service.rotate(input())).resolves.toEqual({
      applied: true,
      auditId: 'rotation1',
      closedAuditIds: ['a1', 'b2'],
      adminAction: true,
    });
    expect(verify).toHaveBeenCalledWith(OTP, {
      action: 'ton:wallet-rotated',
      amountTiyin: 0n,
      target: `wallet ${NEW}`,
      flags: 'close a1,b2',
    });
    expect(createRotation).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        newWallet: NEW,
        after: expect.objectContaining({
          closedAuditIds: ['a1', 'b2'],
          otpVerified: true,
        }) as unknown,
      }),
    );
    expect(adminAction).toHaveBeenCalledWith('rotation1');
  });

  it('only the owner CLI channel', async () => {
    const { service, createRotation } = serviceWith([stateOf(['a1'])], { channel: {} });
    await expect(service.rotate(input())).rejects.toEqual(refusal('actor', 'OWNER_REQUIRED'));
    await expect(service.preview({ newWallet: NEW })).rejects.toEqual(
      refusal('actor', 'OWNER_REQUIRED'),
    );
    expect(createRotation).not.toHaveBeenCalled();
  });

  it.each([
    ['a short reason', input({ reason: 'rotated' }), 'reason', 'TOO_SHORT'],
    ['a wrong re-typed wallet', input({ confirmWallet: OLD }), 'confirmWallet', 'MISMATCH'],
    ['no code', input({ otp: undefined }), 'otp', 'OTP_REQUIRED'],
    ['the old wallet', input({ newWallet: OLD }), 'newWallet', 'NOT_CONFIGURED_WALLET'],
    ['no address', input({ newWallet: 'EQ-nope' }), 'newWallet', 'INVALID_ADDRESS'],
  ])('%s: refused, nothing written', async (_name, request, field, reason) => {
    const { service, createRotation, verify } = serviceWith([stateOf(['a1'])]);
    await expect(service.rotate(request)).rejects.toEqual(refusal(field, reason));
    expect(createRotation).not.toHaveBeenCalled();
    if (field !== 'otp') expect(verify).not.toHaveBeenCalled();
  });

  it('TON_WALLET_ADDRESS not set, or the configured wallet signed an incident: refused', async () => {
    const unset = serviceWith([stateOf(['a1'])], { configured: undefined });
    await expect(unset.service.rotate(input())).rejects.toEqual(
      refusal('TON_WALLET_ADDRESS', 'NOT_SET'),
    );
    const own = serviceWith([stateOf(['a1'], [OLD, NEW])]);
    await expect(own.service.rotate(input())).rejects.toEqual(
      refusal('newWallet', 'COMPROMISED_WALLET'),
    );
    expect(own.verify).not.toHaveBeenCalled();
  });

  it('an incident written after the code was sent: OTP_MISMATCH, nothing written', async () => {
    const { service, createRotation } = serviceWith([stateOf(['a1']), stateOf(['a1', 'c3'])]);
    await expect(service.rotate(input())).rejects.toEqual(refusal('otp', 'OTP_MISMATCH'));
    expect(createRotation).not.toHaveBeenCalled();
  });

  it('nothing open (a re-run): nothing asked, nothing written', async () => {
    const { service, verify, createRotation } = serviceWith([stateOf([])]);
    await expect(service.rotate(input({ otp: undefined }))).resolves.toEqual({
      applied: false,
      auditId: null,
      closedAuditIds: [],
      adminAction: false,
    });
    expect(verify).not.toHaveBeenCalled();
    expect(createRotation).not.toHaveBeenCalled();
  });
});
