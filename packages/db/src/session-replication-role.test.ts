import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

// Review p10 S2 (SA I-R2): `SET session_replication_role = replica` switches every trigger off, the
// guards included. Only tests use it (the test role is a superuser, to build states the guards
// refuse); production code never does, and the runtime DB role must not be able to (D-67 (12)).
// This scan keeps it that way: outside a test folder the word may appear only in an SQL comment.

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SCANNED = ['apps', 'packages', 'scripts', 'docker', 'e2e'].filter((top) =>
  existsSync(join(ROOT, top)),
);
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.next', '.turbo', 'coverage', 'generated']);
const CODE = /(\.(ts|tsx|mts|cts|js|mjs|cjs|sql|sh|ya?ml|conf)|^Dockerfile.*)$/;
// Case-insensitive, like SQL itself (review round 3, CR #5).
const WORD = /session_replication_role/i;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : files(path);
    return CODE.test(entry.name) ? [path] : [];
  });
}

const isTestPath = (path: string): boolean => {
  const parts = relative(ROOT, path).split(sep);
  const name = parts.at(-1) ?? '';
  return (
    parts.includes('test') ||
    parts.includes('__tests__') ||
    /\.(test|spec|e2e-spec)\.[cm]?[jt]sx?$/.test(name)
  );
};

interface Scanned {
  readonly path: string;
  readonly text: string;
}

/** Lines outside test folders that name the setting, except SQL comment lines. */
function offenders(walked: readonly Scanned[]): string[] {
  return walked
    .filter(({ path }) => !isTestPath(path))
    .flatMap(({ path, text }) =>
      text
        .split('\n')
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => WORD.test(line))
        .filter(({ line }) => !(path.endsWith('.sql') && line.trimStart().startsWith('--')))
        .map(({ i }) => `${relative(ROOT, path)}:${String(i + 1)}`),
    );
}

// One walk of the repository, and one read of each file, for every assertion (review CR open item
// 4). The walk and the ~2 300 reads are I/O setup, not under test: beside every other package's
// tests in `npm run verify` they took 6–12 s, more than a test's 5 s, so they run here with a budget
// of their own and the tests only look at what is in memory. The file count has a ceiling: a walk
// that suddenly sees far more files (a build or report folder no longer skipped) fails here instead
// of slowly eating the budget.
const SCAN_MS = 60_000;
const MAX_FILES = 5_000;

describe('session_replication_role is used by tests only', () => {
  let walked: Scanned[] = [];
  beforeAll(() => {
    walked = SCANNED.flatMap((top) => files(join(ROOT, top))).map((path) => ({
      path,
      text: readFileSync(path, 'utf8'),
    }));
  }, SCAN_MS);

  it('the walk stays small: fewer than MAX_FILES files', () => {
    expect(walked.length).toBeGreaterThan(0);
    expect(walked.length).toBeLessThan(MAX_FILES);
  });

  it('no production file sets it (SQL comments aside)', () => {
    expect(offenders(walked)).toEqual([]);
  });

  it('the scan covers docker/ and e2e/ and sees the test helpers that do use it', () => {
    expect(SCANNED).toEqual(expect.arrayContaining(['docker', 'e2e']));
    const helpers = walked
      .filter(({ path }) => isTestPath(path))
      .filter(({ text }) => WORD.test(text));
    expect(helpers.map(({ path }) => relative(ROOT, path).split(sep).join('/'))).toContain(
      'packages/db/test/order-fixtures.ts',
    );
  });
});
