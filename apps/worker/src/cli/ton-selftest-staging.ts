import { existsSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RecordFile } from '../ton/ton-selftest-recorder';
import {
  OutputRefusal,
  assertLocalPath,
  assertNotInSecrets,
  realPathOf,
  within,
  type PathPolicy,
} from './local-paths';

// The staging folder of `ton:selftest --record` (S12, Q-15): the owner reads it, then sends it to
// the chat. The rules are the Fragment recorder's own (cli/local-paths.ts, SA L-4): a local folder
// (no network or device path, no OneDrive, OneDrive roots checked as text first), outside every
// git repository and outside ggpin-secrets, checked on its REAL path (junctions and symlinks
// resolved), new or empty. The folder is checked again right before anything is written, and its
// real path must still be the one prepared (SA L-3: a junction swapped in meanwhile is refused).
// Files are created once (`wx`). Messages name the option, never the folder.
// Windows (SA I-5): the 0o700 / 0o600 modes are POSIX bits that NTFS ignores; there the folder and
// its files take the ACL inherited from their parent (under the owner's profile: the owner, SYSTEM
// and Administrators). Accepted: the files hold sanitized testnet answers only.

export { OutputRefusal as StagingRefusal } from './local-paths';

const OPTION = '--fixtures';

function assertAllowed(dir: string, policy: PathPolicy): string {
  assertLocalPath(dir, OPTION, policy);
  assertNotInSecrets(dir, OPTION);
  return realPathOf(dir, OPTION);
}

/** A prepared folder: the path given and the real path it had when it was made. */
export interface StagingDir {
  readonly dir: string;
  readonly real: string;
}

/** Checked, created (0o700), then checked again on its real path. Nothing is signed before. */
export async function prepareStagingDir(dir: string, policy: PathPolicy): Promise<StagingDir> {
  assertAllowed(dir, policy);
  if (existsSync(dir) && (await readdir(dir)).length > 0) {
    throw new OutputRefusal(`${OPTION} folder is not empty`);
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return { dir, real: assertAllowed(dir, policy) };
}

/**
 * Writes the clean files, each on its own (CR #7): one that cannot be written is reported as
 * `not staged: <file>` and the rest still go. A withheld one is reported by its rule names only.
 * The folder is checked again first (SA L-3); if it moved or broke a rule, nothing is written.
 */
export async function writeStaged(
  staging: StagingDir,
  policy: PathPolicy,
  files: readonly RecordFile[],
  say: (line: string) => void,
): Promise<void> {
  const real = assertAllowed(staging.dir, policy);
  if (!(within(real, staging.real) && within(staging.real, real))) {
    throw new OutputRefusal(`${OPTION} folder is not the one prepared`);
  }
  for (const f of files) {
    if ('withheld' in f) {
      say(`withheld: ${f.file} (${f.withheld.join(', ')})`);
      continue;
    }
    try {
      await writeFile(path.join(real, f.file), f.text, { mode: 0o600, flag: 'wx' });
      say(`staged: ${f.file}`);
    } catch {
      say(`not staged: ${f.file}`);
    }
  }
}
