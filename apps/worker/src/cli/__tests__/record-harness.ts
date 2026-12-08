import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FAKE,
  OWNER_WALLET,
  allSecretForms,
  cookieLine,
} from '../../adapters/fragment/__tests__/fragment-fakes';
import { fragmentRecordMain } from '../fragment-record-main';
import { fakeFragment, type FakeFragment, type Override } from './fake-fragment';

// Runs `fragmentRecordMain` against the fake fragment.com in a fresh temp folder (outside every
// git repository): raw responses in <tmp>/raw, staged fixtures in <tmp>/staging.

/**
 * One whole recorder run per test: a dozen fake exchanges, each sanitized and leak-checked
 * (every secret form, base64 runs scanned at every bit offset) before a file is written. Alone it
 * takes a second or two; in a full parallel `jest` run the CPU is shared with ~200 other suites
 * and the same run took over 5 s on main too (2026-12-08: fragment-record-flow and -premium hit
 * Jest's 5 s default there, and pass with --runInBand). The work is bounded and deterministic, so
 * the suites that run the recorder (every one that imports this harness) get a longer limit;
 * nothing is retried.
 */
export const RECORDER_RUN_TIMEOUT_MS = 30_000;
jest.setTimeout(RECORDER_RUN_TIMEOUT_MS);

export interface Harness {
  readonly base: () => string;
  readonly rawDir: () => string;
  readonly stagingDir: () => string;
  readonly staged: (name: string) => string;
}

export function useTempFolder(): Harness {
  let base = '';
  beforeEach(() => {
    base = mkdtempSync(path.join(os.tmpdir(), 'fragment-record-'));
    writeFileSync(path.join(base, 'cookies.txt'), `Cookie: ${cookieLine()}\n`);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));
  const rawDir = (): string => path.join(base, 'raw');
  const stagingDir = (): string => path.join(base, 'staging');
  return {
    base: () => base,
    rawDir,
    stagingDir,
    staged: (name) => readFileSync(path.join(stagingDir(), name), 'utf8'),
  };
}

/** The purchase steps with the flags they require (R-2, R-4). */
export const CONFIRM = [
  '--phone',
  FAKE.phone,
  '--confirm-no-payment',
  '--wallet',
  OWNER_WALLET,
  '--name',
  FAKE.displayName,
];

export interface Run {
  readonly code: number;
  readonly stdout: string[];
  readonly stderr: string[];
  readonly sleeps: number[];
  readonly fake: FakeFragment;
}

export interface RunOptions {
  readonly override?: Override;
  readonly env?: Record<string, string>;
  /** Replaces the default --out/--fixtures pair. */
  readonly dirs?: string[];
  /** Replaces the default `--telegram-id <fake id>`. */
  readonly idArgs?: string[];
  /** Node command-line options the run pretends to have (I-4); none by default. */
  readonly execArgv?: string[];
  /** Replaces the default `--cookies cookies.txt` value. */
  readonly cookies?: string;
  /** Replaces the home folder (the temp folder by default). */
  readonly home?: string;
  /** Replaces the working folder (the temp folder by default). */
  readonly cwd?: string;
}

export async function runRecorder(
  h: Harness,
  extra: string[],
  options: RunOptions = {},
): Promise<Run> {
  const fake = fakeFragment(options.override);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const sleeps: number[] = [];
  const dirs = options.dirs ?? ['--out', h.rawDir(), '--fixtures', h.stagingDir()];
  const code = await fragmentRecordMain(
    [
      '--cookies',
      options.cookies ?? 'cookies.txt',
      '--username',
      `@${FAKE.username}`,
      ...(options.idArgs ?? ['--telegram-id', FAKE.telegramId]),
      ...dirs,
      ...extra,
    ],
    {
      fetch: fake.fetch,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      now: () => new Date('2030-01-02T03:04:05.000Z'),
      home: options.home ?? h.base(),
      cwd: options.cwd ?? h.base(),
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
      env: options.env ?? { NODE_ENV: 'development' },
      execArgv: options.execArgv ?? [],
    },
  );
  return { code, stdout, stderr, sleeps, fake };
}

export function expectClean(text: string, extra: string[] = []): void {
  const lower = text.toLowerCase();
  for (const secret of [...allSecretForms(), ...extra]) {
    expect({ secret, found: lower.includes(secret.toLowerCase()) }).toEqual({
      secret,
      found: false,
    });
  }
}
