import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createPrismaClient } from '@repo/db';
import { Redis } from 'ioredis';
import { RedisLockStore } from '../bank-feed/client/leader-lock';
import type { WorkerConfig } from '../config/config.module';
import { EnvValidationError, loadProcessEnv } from '../config/env';
import { tonSelftestOneDriveRoots } from '../config/ton-selftest-env';
import { errorKind } from '../ton/ton-db-errors';
import {
  buildTonGateway,
  buildTonWallet,
  tonExpiryWitnessesOf,
  tonTimingOf,
} from '../ton/ton-factories';
import { TonWalletLock } from '../ton/ton-lock';
import type { NoticeQueue } from '../ton/ton-notifier';
import { RecordingTonGateway } from '../ton/ton-recording.gateway';
import { selftestConfirmService } from '../ton/ton-selftest-confirm';
import {
  runTonSelftest,
  SelftestRefusedError,
  type SelftestReport,
} from '../ton/ton-selftest-flow';
import {
  TonRecordRefusedError,
  TonSelftestRecorder,
  selftestRoles,
} from '../ton/ton-selftest-recorder';
import { TON_WALLET_LOCK_KEY, signLagMaxSec } from '../ton/ton-tokens';
import { TonSecretError } from '../ton/ton-mnemonic';
import { TonWalletError, type TonWallet } from '../ton/ton-wallet';
import { WORKER_SESSION_TIMEOUTS } from '../infra/prisma/worker-session-timeouts';
import type { PathPolicy } from './local-paths';
import { tonSelftestMain } from './ton-selftest-main';
import { writeStaged, type StagingDir } from './ton-selftest-staging';

// The TESTNET self-test of the TON module (plan S5 CLI, S12 step 1), for the owner, with the
// owner's explicit approval only. Needs the worker's env with TON_NETWORK=testnet,
// FULFILLMENT_DRY_RUN=false and the testnet hot wallet (TON_MNEMONIC_ENC, WALLET_ENC_KEY_FILE,
// TON_WALLET_ADDRESS), plus DATABASE_URL and REDIS_URL:
//   npm run ton:selftest -w worker [-- --record [--fixtures <absolute folder>]]
// Mainnet, a dry run and NODE_ENV=production are refused (exit 2) before anything is opened. It
// moves 0.01 TON from the hot wallet to the same key's subwallet 1 and records both test transfers
// as SELFTEST rows. With --record (S12, Q-15, docs/06) it also probes toncenter's "not found"
// answer, bounces 0.01 TON off the never-deployed subwallet 2, and stages sanitized recordings of
// every answer for the owner (ton-selftest-recorder.ts). Notices are printed here, not queued.

const say = (line: string): void => {
  process.stderr.write(`ton-selftest: ${line}\n`);
};

const printNotices: NoticeQueue = {
  add: (_name, _data, options) => {
    say(`owner notice ${options.jobId}`);
    return Promise.resolve();
  },
};

const policy: PathPolicy = { oneDriveRoots: tonSelftestOneDriveRoots() };

interface Recording {
  readonly staging: StagingDir;
  readonly recorder: TonSelftestRecorder;
}

async function stage(
  recording: Recording,
  report: SelftestReport | null,
  wallet: TonWallet,
): Promise<void> {
  try {
    const files = recording.recorder.files(report, new Date(), selftestRoles(wallet));
    await writeStaged(recording.staging, policy, files, say);
  } catch (error) {
    say(`the recording was not staged (${errorKind(error)})`);
  }
}

async function runLive(env: WorkerConfig, staging: StagingDir | null): Promise<number> {
  const recording: Recording | null =
    staging === null ? null : { staging, recorder: new TonSelftestRecorder(env.TON_NETWORK) };
  if (staging !== null) say(`recording; staging folder: ${path.basename(staging.dir)}`);
  const wallet = await buildTonWallet(env);
  const live = buildTonGateway(env, wallet, recording?.recorder);
  const gateway = recording === null ? live : new RecordingTonGateway(live, recording.recorder);
  const timing = tonTimingOf(env);
  // Network waits and sleeps run outside transactions (only local signing is inside one).
  const holder = { client: createPrismaClient(env.DATABASE_URL, WORKER_SESSION_TIMEOUTS) };
  const redis = new Redis(env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
  // The chain reader reads through the same (recording) gateway as the steps (CR #6).
  const { transfers, confirm } = selftestConfirmService({
    holder,
    gateway,
    wallet,
    timing,
    witnesses: tonExpiryWitnessesOf(env),
    notices: printNotices,
  });
  let report: SelftestReport | null = null;
  try {
    report = await runTonSelftest(
      {
        network: env.TON_NETWORK,
        wallet,
        gateway,
        transfers,
        confirm,
        lock: new TonWalletLock(new RedisLockStore(redis), TON_WALLET_LOCK_KEY, timing.lockTtlMs),
        limits: {
          perOrderMaxNano: env.TON_MAX_PER_ORDER_NANO,
          dailyMaxNano: env.TON_MAX_DAILY_NANO,
        },
        feeReserveNano: env.TON_FEE_RESERVE_NANO,
        validSec: env.TON_SEND_VALID_SEC,
        maxSignLagSec: signLagMaxSec(timing),
        say,
        sleep: async (ms) => {
          await delay(ms);
        },
      },
      { record: recording !== null },
    );
    say(report.ok ? 'PASSED' : 'FAILED');
    return report.ok ? 0 : 1;
  } finally {
    // A run that stopped half way is staged too: what was answered up to then is the point.
    if (recording !== null) await stage(recording, report, wallet);
    await holder.client.$disconnect();
    redis.disconnect();
  }
}

tonSelftestMain(process.argv.slice(2), {
  loadEnv: loadProcessEnv,
  run: runLive,
  err: say,
  home: homedir(),
  now: new Date(),
  staging: policy,
}).then(
  (code) => process.exit(code),
  (error: unknown) => {
    const readable =
      error instanceof EnvValidationError ||
      error instanceof TonWalletError ||
      error instanceof TonSecretError ||
      error instanceof SelftestRefusedError ||
      error instanceof TonRecordRefusedError;
    say(readable ? error.message : errorKind(error));
    process.exit(2);
  },
);
