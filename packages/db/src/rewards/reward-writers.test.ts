import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

// Phase 10 S3: a REFERRAL_BONUS ledger entry and a cashback EARN coin entry are written in ONE place,
// the delivery hook (packages/db/src/rewards/), inside the DELIVERED transaction; the database
// refuses any other at COMMIT (p10_rewards_guard). This scan keeps the code honest too: outside a
// test folder, an object literal that writes such an entry may appear only under
// packages/db/src/rewards/: a REFERRAL_BONUS next to a ledger column (`amountTiyin`, `refType`), or
// an EARN next to `refType: 'ORDER'` (cashback; review CR #11: the bonus-code EARN of S7, refType
// BONUS, has its own writer and guard). A notice job `{ kind: 'REFERRAL_BONUS', refId }` names no
// such column and is not a write.

const ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
// Production code lives in apps/*/src and packages/*/src (plus scripts/): only those are walked,
// so the scan stays cheap beside the other repository scans of this package.
const SCANNED = ['apps', 'packages']
  .flatMap((top) => readdirSync(join(ROOT, top)).map((name) => join(top, name, 'src')))
  .concat('scripts')
  .filter((dir) => existsSync(join(ROOT, dir)));
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.next', '.turbo', 'coverage', 'generated']);
const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const ALLOWED = 'packages/db/src/rewards/';
const KIND = /kind\s*:\s*['"`](REFERRAL_BONUS|EARN)['"`]/;
const LEDGER_COLUMN = /\b(amountTiyin|refType)\b/;
const CASHBACK_REF = /refType\s*:\s*['"`]ORDER['"`]/;
// The object a `kind:` belongs to: this many lines on either side.
const WINDOW = 6;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : files(path);
    return CODE.test(entry.name) ? [path] : [];
  });
}

const posix = (path: string): string => relative(ROOT, path).split(sep).join('/');

const isTestPath = (path: string): boolean => {
  const parts = posix(path).split('/');
  const name = parts.at(-1) ?? '';
  return (
    parts.includes('test') ||
    parts.includes('__tests__') ||
    /\.(test|spec|e2e-spec)\.[cm]?[jt]sx?$/.test(name)
  );
};

/** `path:line` of every entry-writing literal of the two kinds in production code. */
function writers(walked: readonly string[]): string[] {
  return walked
    .filter((path) => !isTestPath(path))
    .flatMap((path) => {
      const lines = readFileSync(path, 'utf8').split('\n');
      return lines.flatMap((line, i) => {
        const kind = KIND.exec(line)?.[1];
        if (kind === undefined) return [];
        const around = lines.slice(Math.max(0, i - WINDOW), i + WINDOW + 1).join('\n');
        const writes = kind === 'EARN' ? CASHBACK_REF.test(around) : LEDGER_COLUMN.test(around);
        return writes ? [`${posix(path)}:${String(i + 1)}`] : [];
      });
    });
}

// One walk for every assertion (review CR open item 4), a bounded budget beside turbo's other
// suites, and a ceiling on the file count (about 2 000 today): a walk that suddenly sees far more
// files (a build folder no longer skipped) fails here instead of slowly eating the budget.
const SCAN_MS = 30_000;
const MAX_FILES = 5_000;

describe('REFERRAL_BONUS and cashback EARN are written only by the delivery hook', () => {
  let walked: string[] = [];
  let found: string[] = [];
  beforeAll(() => {
    walked = SCANNED.flatMap((top) => files(join(ROOT, top)));
    found = writers(walked);
  }, SCAN_MS);

  it('the walk stays small: fewer than MAX_FILES files', () => {
    expect(walked.length).toBeGreaterThan(0);
    expect(walked.length).toBeLessThan(MAX_FILES);
  });

  it('no production file outside packages/db/src/rewards/ writes one', () => {
    expect(found.filter((at) => !at.startsWith(ALLOWED))).toEqual([]);
  });

  it('the scan sees the hook itself (both kinds), so it is not blind', () => {
    const own = found.filter((at) => at.startsWith(`${ALLOWED}delivery-rewards.ts:`));
    expect(own).toHaveLength(2);
  });
});
