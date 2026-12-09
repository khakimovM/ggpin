import { FakeTonGateway } from '../fake-ton.gateway';
import { rawAddress } from '../ton-address';
import { SELFTEST_BOUNCE_SUBWALLET, bounceStep, notFoundProbe } from '../ton-selftest-record-steps';
import type { SelftestDeps } from '../ton-selftest-sign';
import type { TonTransferRepository } from '../ton-transfer.repository';
import { dryRunTonWallet, walletContractFor, type TransferToSign } from '../ton-wallet';

// The two `--record` steps (S12, Q-15) without a database: the probe is a read, and the bounce
// step's message is checked at signing (the store answers BUSY, so nothing is sent).

const NOW = 1_800_000_000;
const TON = 1_000_000_000n;
const mustNotRun = () => Promise.reject(new Error('must not be used'));

function setup() {
  const wallet = dryRunTonWallet('testnet');
  const gateway = new FakeTonGateway({ production: false, dryRun: true });
  gateway.setChainTime(NOW);
  gateway.registerWallet(wallet, 10n * TON);
  const signed: TransferToSign[] = [];
  const realSign = wallet.sign.bind(wallet);
  jest.spyOn(wallet, 'sign').mockImplementation((transfer) => {
    signed.push(transfer);
    return realSign(transfer);
  });
  const stored: string[] = [];
  const signAndStore: TonTransferRepository['signAndStore'] = (request) => {
    stored.push(request.toAddress);
    request.sign();
    return Promise.resolve({ kind: 'BUSY' });
  };
  const deps: SelftestDeps = {
    network: 'testnet',
    wallet,
    gateway,
    transfers: { signAndStore, markBroadcast: mustNotRun },
    confirm: { awaitOutcome: mustNotRun },
    lock: { acquire: mustNotRun },
    limits: { perOrderMaxNano: TON, dailyMaxNano: TON },
    feeReserveNano: 0n,
    validSec: 60,
    maxSignLagSec: 90,
    say: () => undefined,
    sleep: () => Promise.resolve(),
  };
  return { deps, gateway, wallet, signed, stored };
}

describe('ton:selftest --record steps', () => {
  it('NOT_FOUND_PROBE: a recognised "not found" is a pass, nothing is signed or sent', async () => {
    const { deps, gateway, signed } = setup();
    const result = await notFoundProbe(deps);
    expect([result.step, result.ok, result.transferId]).toEqual(['NOT_FOUND_PROBE', true, null]);
    expect(signed).toHaveLength(0);
    expect(gateway.callCount('sendBoc')).toBe(0);
  });

  it('NOT_FOUND_PROBE: an answer that is not recognised fails the step, naming the reason only', async () => {
    const { deps, gateway } = setup();
    gateway.failNext('findResultTx', 1, 'HTTP');
    const result = await notFoundProbe(deps);
    expect(result.ok).toBe(false);
    expect(result.note).toContain('NOT recognised (HTTP)');
  });

  it('BOUNCE: bounceable, no StateInit, to the never-deployed subwallet 2; a refused store sends nothing', async () => {
    const { deps, gateway, wallet, signed, stored } = setup();
    const result = await bounceStep(deps, () => Promise.resolve());
    const empty = walletContractFor(wallet.own.publicKey, 'testnet', SELFTEST_BOUNCE_SUBWALLET);
    expect(stored).toEqual([rawAddress(empty.address)]);
    expect(signed).toHaveLength(1);
    const [transfer] = signed;
    expect(transfer?.bounce).toBe(true);
    expect(transfer?.destinationInit).toBeUndefined();
    expect(transfer?.to.equals(empty.address)).toBe(true);
    expect([result.step, result.ok, result.note]).toEqual([
      'BOUNCE',
      false,
      'nothing was signed (BUSY)',
    ]);
    expect(gateway.callCount('sendBoc')).toBe(0);
  });
});
