import path from 'node:path';
import { parseArgs } from 'node:util';
import { OutputRefusal, assertLocalForm, isAbsoluteRoot } from './local-paths';

// Arguments of `ton:selftest` (plan S5 CLI; `--record` S12, Q-15). Without arguments it runs as
// before. `--record` also stages sanitized recordings of what toncenter and the chain answered,
// in a NEW or empty folder outside every git repository and outside ggpin-secrets (default
// ~/Desktop/ggpin-fixtures-staging/ton-selftest-<time>); `--fixtures` names another one.

export const TON_SELFTEST_USAGE =
  'usage: ton:selftest [--record [--fixtures <absolute path of an empty local folder>]]';

export class SelftestUsageError extends Error {
  constructor(reason: string) {
    super(`${reason}\n${TON_SELFTEST_USAGE}`);
    this.name = 'SelftestUsageError';
  }
}

export interface SelftestArgs {
  /** The staging folder of `--record`, or null without it. */
  readonly stagingDir: string | null;
}

export interface SelftestArgsContext {
  readonly home: string;
  readonly now: Date;
}

const stamp = (now: Date): string => now.toISOString().replace(/[:.]/g, '-');

function valuesOf(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: { record: { type: 'boolean' }, fixtures: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch {
    // parseArgs names the offending argument in its message: never echoed.
    throw new SelftestUsageError('unknown or malformed argument');
  }
}

export function parseSelftestArgs(argv: readonly string[], ctx: SelftestArgsContext): SelftestArgs {
  const values = valuesOf(argv);
  const record = values.record === true;
  if (!record) {
    if (values.fixtures !== undefined) throw new SelftestUsageError('--fixtures needs --record');
    return { stagingDir: null };
  }
  const given = values.fixtures;
  if (given === undefined) {
    const folder = `ton-selftest-${stamp(ctx.now)}`;
    return { stagingDir: path.join(ctx.home, 'Desktop', 'ggpin-fixtures-staging', folder) };
  }
  if (given.trim() === '') throw new SelftestUsageError('--fixtures is empty');
  // The value as given, before anything resolves it: a network or device path never reaches the
  // file system (cli/local-paths.ts).
  try {
    assertLocalForm(given, '--fixtures');
  } catch (error) {
    if (error instanceof OutputRefusal) throw new SelftestUsageError(error.message);
    throw error;
  }
  // CR #8: `npm run -w worker` runs in apps/worker, inside the repository: a relative folder
  // would not be where the owner thinks. Only an absolute local path is taken.
  if (!isAbsoluteRoot(given)) {
    throw new SelftestUsageError('--fixtures must be an absolute path (C:\\... or /...)');
  }
  return { stagingDir: given };
}
