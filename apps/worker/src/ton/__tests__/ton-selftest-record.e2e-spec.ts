import { parseMajor } from '@repo/shared';
import { PrismaService } from '../../infra/prisma/prisma.service';
import type { TonWalletLock } from '../ton-lock';
import type { NoticeQueue } from '../ton-notifier';
import { RecordingTonGateway } from '../ton-recording.gateway';
import { selftestConfirmService } from '../ton-selftest-confirm';
import { SELFTEST_BOUNCE_SUBWALLET } from '../ton-selftest-record-steps';
import { TonSelftestRecorder, selftestKnownValues, selftestRoles } from '../ton-selftest-recorder';
import { runTonSelftest, SELFTEST_AMOUNT_NANO, type SelftestDeps } from '../ton-selftest-flow';
import { TON_WALLET_LOCK, signLagMaxSec } from '../ton-tokens';
import { walletContractFor } from '../ton-wallet';
import { transfersOf } from './ton-e2e.fixtures';
import { PAST_VALID_SEC, SIGN_AT_SEC, TEST_TIMING, pinChain, useTonE2e } from './ton-e2e.harness';

// `ton:selftest --record` (S12, Q-15) on the fake chain and the scratch database: nobody runs it
// against testnet here. The read-only NOT_FOUND_PROBE comes first; after A and B the BOUNCE step
// pays the never-deployed subwallet 2 (bounceable, no StateInit) and must end BOUNCED with the
// value back minus the bounce cost. The confirm service is built as the CLI builds it
// (selftestConfirmService) on the RECORDING gateway (CR #6), so the reader's own reads land in the
// recording too. The fake chain bounces only on `destination(..., 'BOUNCE')`: the real chain does it
// by itself, and the owner's testnet recording is what pins the fake's shapes (fake-ton.gateway.ts).

const t = useTonE2e();
const TON = (major: string): bigint => parseMajor('TON', major);
const notices: string[] = [];
const printNotices: NoticeQueue = {
  add: (_name, _data, options) => {
    notices.push(String(options.jobId));
    return Promise.resolve();
  },
};

function depsFor(lines: string[], recorder: TonSelftestRecorder): SelftestDeps {
  const gateway = new RecordingTonGateway(t.gateway, recorder);
  const { transfers, confirm } = selftestConfirmService({
    holder: t.ton.moduleRef.get(PrismaService),
    gateway,
    wallet: t.wallet,
    timing: TEST_TIMING,
    witnesses: [],
    notices: printNotices,
  });
  return {
    network: 'testnet',
    wallet: t.wallet,
    gateway,
    transfers,
    confirm: {
      awaitOutcome: (transferId, keepAlive) => {
        pinChain(t.gateway, PAST_VALID_SEC);
        return confirm.awaitOutcome(transferId, keepAlive);
      },
    },
    lock: t.ton.moduleRef.get<TonWalletLock>(TON_WALLET_LOCK),
    limits: { perOrderMaxNano: TON('50'), dailyMaxNano: TON('500') },
    feeReserveNano: t.env.TON_FEE_RESERVE_NANO,
    validSec: t.env.TON_SEND_VALID_SEC,
    maxSignLagSec: signLagMaxSec(TEST_TIMING),
    say: (line) => lines.push(line),
    sleep: () => {
      t.gateway.advance(70);
      return Promise.resolve();
    },
  };
}

describe('ton:selftest --record on the fake chain', () => {
  it('probe, A, B, then a BOUNCE off the empty subwallet 2; three SELFTEST rows; clean staging', async () => {
    pinChain(t.gateway, SIGN_AT_SEC);
    const empty = walletContractFor(t.wallet.own.publicKey, 'testnet', SELFTEST_BOUNCE_SUBWALLET);
    t.gateway.destination(empty.address, 'BOUNCE');
    const recorder = new TonSelftestRecorder('testnet');
    const lines: string[] = [];
    const report = await runTonSelftest(depsFor(lines, recorder), { record: true });

    expect(report.steps.map((s) => [s.step, s.ok, s.status])).toEqual([
      ['NOT_FOUND_PROBE', true, null],
      ['EXPIRED_PROOF', true, 'EXPIRED'],
      ['TRANSFER', true, 'CONFIRMED'],
      ['BOUNCE', true, 'BOUNCED'],
    ]);
    expect(report.ok).toBe(true);
    const rows = await transfersOf(t.db, t.wallet.rawAddress);
    expect(rows.map((r) => r.purpose)).toEqual(['SELFTEST', 'SELFTEST', 'SELFTEST']);
    expect(rows.find((r) => r.status === 'BOUNCED')?.toAddress).toBe(empty.address.toRawString());
    expect(t.gateway.callCount('sendBoc')).toBe(3);
    // The value came back: the empty subwallet holds nothing, nothing was deployed there.
    expect(t.gateway.balanceOf(empty.address)).toBe(0n);
    expect(lines.some((line) => line.startsWith('C PASS'))).toBe(true);
    expect(SELFTEST_AMOUNT_NANO).toBe(TON('0.01'));

    const files = recorder.files(report, new Date(), selftestRoles(t.wallet));
    expect(files.every((f) => 'text' in f)).toBe(true);
    const chain = files.map((f) => (f.file === 'chain.json' && 'text' in f ? f.text : '')).join('');
    // The reader's own looks while it confirmed B and C: the destinations' results, the bounce.
    const found = chain.match(/"operation": "findResultTx"/g) ?? [];
    expect(found.length).toBeGreaterThanOrEqual(2);
    expect(chain).toContain('"aborted": true');
    expect(chain).toContain('"bounced": true');
    expect(chain).toContain('<subwallet-2>');
    const all = files.map((f) => ('text' in f ? f.text : '')).join('\n');
    expect(all).toContain('"step": "BOUNCE"');
    expect(all).toContain('"operation": "sendBoc"');
    for (const value of selftestKnownValues(t.wallet)) {
      expect(all.toLowerCase()).not.toContain(value.toLowerCase());
    }
    expect(lines.some((line) => line.startsWith('P recorded'))).toBe(true);
  });

  it('an unrecognized probe answer is recorded, not a verdict: the run still passes', async () => {
    pinChain(t.gateway, SIGN_AT_SEC);
    const empty = walletContractFor(t.wallet.own.publicKey, 'testnet', SELFTEST_BOUNCE_SUBWALLET);
    t.gateway.destination(empty.address, 'BOUNCE');
    // The probe is the run's first findResultTx: the chain answers it with an HTTP error.
    t.gateway.failNext('findResultTx', 1, 'HTTP');
    const lines: string[] = [];
    const report = await runTonSelftest(depsFor(lines, new TonSelftestRecorder('testnet')), {
      record: true,
    });
    expect(report.steps.map((s) => [s.step, s.ok])).toEqual([
      ['NOT_FOUND_PROBE', false],
      ['EXPIRED_PROOF', true],
      ['TRANSFER', true],
      ['BOUNCE', true],
    ]);
    expect(report.ok).toBe(true);
    expect(lines.filter((line) => line.startsWith('P '))).toEqual([
      'P unrecognized: the "not found" answer is NOT recognised (HTTP): see http.json',
    ]);
    expect(lines.some((line) => line.includes('FAIL'))).toBe(false);
  });
});
