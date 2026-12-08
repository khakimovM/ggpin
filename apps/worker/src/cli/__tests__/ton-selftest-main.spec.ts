import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { tonSelftestOneDriveRoots } from '../../config/ton-selftest-env';
import type { SelftestConfig } from '../../ton/ton-selftest-flow';
import { parseSelftestArgs } from '../ton-selftest-args';
import { SELFTEST_REFUSED_EXIT, tonSelftestMain } from '../ton-selftest-main';
import { prepareStagingDir, writeStaged, type StagingDir } from '../ton-selftest-staging';

// What `ton:selftest` decides before anything is opened (S12, Q-15): mainnet, a dry run and
// production exit 2 with or without --record, and the staging folder is checked (and made) only
// for a testnet run; nothing is built (`run`) after a refusal.

const TESTNET: SelftestConfig = {
  NODE_ENV: 'development',
  TON_NETWORK: 'testnet',
  FULFILLMENT_DRY_RUN: false,
};
const NOW = new Date('2026-12-08T10:00:00.000Z');

let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'ton-selftest-main-'));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

async function main(
  argv: string[],
  env: SelftestConfig,
  oneDriveRoots: Array<{ name: string; path: string }> = [],
) {
  const lines: string[] = [];
  const run = jest.fn<Promise<number>, [SelftestConfig, StagingDir | null]>().mockResolvedValue(0);
  const code = await tonSelftestMain(argv, {
    loadEnv: () => env,
    run,
    err: (line) => lines.push(line),
    home: scratch,
    now: NOW,
    staging: { oneDriveRoots },
  });
  return { code, run, lines };
}

describe('ton:selftest CLI', () => {
  it.each([
    ['mainnet', { ...TESTNET, TON_NETWORK: 'mainnet' } as const, 'mainnet is refused'],
    ['a dry run', { ...TESTNET, FULFILLMENT_DRY_RUN: true }, 'FULFILLMENT_DRY_RUN'],
    ['production', { ...TESTNET, NODE_ENV: 'production' } as const, 'production'],
  ])('--record on %s: exit 2, no staging folder, nothing built', async (_name, env, why) => {
    const dir = path.join(scratch, 'staging');
    const { code, run, lines } = await main(['--record', '--fixtures', dir], env);
    expect(code).toBe(SELFTEST_REFUSED_EXIT);
    expect(SELFTEST_REFUSED_EXIT).toBe(2);
    expect(lines.join('\n')).toContain(why);
    expect(existsSync(dir)).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('mainnet without --record: exit 2 as before', async () => {
    const { code, run } = await main([], { ...TESTNET, TON_NETWORK: 'mainnet' });
    expect(code).toBe(2);
    expect(run).not.toHaveBeenCalled();
  });

  it('bad arguments exit 2 before the env is read, naming no value', async () => {
    for (const argv of [
      ['--fixtures', 'x'],
      ['--nope'],
      ['positional'],
      ['--record', '--fixtures', ' '],
      // CR #8: npm runs the CLI in apps/worker, so only an absolute folder is taken.
      ['--record', '--fixtures', 'relative-staging'],
      ['--record', '--fixtures', '\\\\server\\share\\staging'],
      ['--record', '--fixtures', '//server/share/staging'],
    ]) {
      const { code, run, lines } = await main(argv, TESTNET);
      expect(code).toBe(2);
      expect(run).not.toHaveBeenCalled();
      expect(lines.join('\n')).not.toContain('positional');
    }
  });

  it('testnet --record: the staging folder is made (empty) and handed to the run', async () => {
    const dir = path.join(scratch, 'staging');
    const { code, run } = await main(['--record', '--fixtures', dir], TESTNET);
    expect(code).toBe(0);
    expect(run).toHaveBeenCalledTimes(1);
    const [env, staging] = run.mock.calls[0] ?? [];
    expect(env).toEqual(TESTNET);
    expect(staging?.dir).toBe(dir);
    expect(typeof staging?.real).toBe('string');
    expect(existsSync(dir)).toBe(true);
  });

  it('testnet without --record runs with no staging folder', async () => {
    const { run } = await main([], TESTNET);
    expect(run).toHaveBeenCalledWith(TESTNET, null);
  });

  it('a staging folder that is not empty, in a git repository or in ggpin-secrets is refused', async () => {
    const full = path.join(scratch, 'full');
    mkdirSync(full);
    writeFileSync(path.join(full, 'x.json'), '{}');
    const repo = path.join(scratch, 'repo');
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    const cases: Array<[string, string]> = [
      [full, 'not empty'],
      [path.join(repo, 'staging'), 'git repository'],
      [path.join(scratch, 'ggpin-secrets', 'staging'), 'ggpin-secrets'],
      [path.join(scratch, 'OneDrive - Org', 'staging'), 'OneDrive'],
    ];
    for (const [dir, why] of cases) {
      const { code, run, lines } = await main(['--record', '--fixtures', dir], TESTNET);
      expect([code, lines.join('\n')]).toEqual([2, expect.stringContaining(why)]);
      expect(lines.join('\n')).not.toContain(scratch);
      expect(run).not.toHaveBeenCalled();
    }
  });

  it('the default staging folder is on the Desktop, apart from ggpin-secrets', () => {
    const args = parseSelftestArgs(['--record'], { home: scratch, now: NOW });
    expect(args.stagingDir).toBe(
      path.join(
        scratch,
        'Desktop',
        'ggpin-fixtures-staging',
        'ton-selftest-2026-12-08T10-00-00-000Z',
      ),
    );
  });

  it('OneDrive roots come from the three Windows variables, blanks ignored', () => {
    const roots = tonSelftestOneDriveRoots({
      OneDrive: path.join(scratch, 'od'),
      OneDriveConsumer: ' ',
      OneDriveCommercial: path.join(scratch, 'odc'),
      Other: path.join(scratch, 'x'),
    });
    expect(roots).toEqual([
      { name: 'OneDrive', path: path.join(scratch, 'od') },
      { name: 'OneDriveCommercial', path: path.join(scratch, 'odc') },
    ]);
  });

  it('SA L-4: a OneDrive root is checked like the Fragment recorder does (inside it, or not absolute)', async () => {
    const root = path.join(scratch, 'cloud');
    mkdirSync(root);
    const inside = await main(['--record', '--fixtures', path.join(root, 'staging')], TESTNET, [
      { name: 'OneDrive', path: root },
    ]);
    expect([inside.code, inside.lines.join('\n')]).toEqual([
      2,
      expect.stringContaining('OneDrive'),
    ]);
    const relative = await main(['--record', '--fixtures', path.join(scratch, 'ok')], TESTNET, [
      { name: 'OneDriveConsumer', path: 'cloud' },
    ]);
    expect([relative.code, relative.lines.join('\n')]).toEqual([
      2,
      expect.stringContaining('OneDriveConsumer (a OneDrive root) is not an absolute path'),
    ]);
    expect(relative.run).not.toHaveBeenCalled();
  });

  it('SA L-3: the folder is checked again before writing; a moved folder gets nothing', async () => {
    const staging = await prepareStagingDir(path.join(scratch, 'staging'), { oneDriveRoots: [] });
    const lines: string[] = [];
    const files = [{ file: 'summary.json', text: '{}\n' }];
    const elsewhere = path.join(scratch, 'elsewhere');
    await expect(
      writeStaged({ ...staging, real: elsewhere }, { oneDriveRoots: [] }, files, (l) =>
        lines.push(l),
      ),
    ).rejects.toThrow('not the one prepared');
    expect(existsSync(path.join(staging.dir, 'summary.json'))).toBe(false);
    // Made a git repository after it was prepared: refused as well.
    mkdirSync(path.join(staging.dir, '.git'));
    await expect(
      writeStaged(staging, { oneDriveRoots: [] }, files, (l) => lines.push(l)),
    ).rejects.toThrow('git repository');
    expect(lines).toEqual([]);
  });

  it('CR #7: each file on its own; one that cannot be written does not stop the rest', async () => {
    const staging = await prepareStagingDir(path.join(scratch, 'staging'), { oneDriveRoots: [] });
    writeFileSync(path.join(staging.dir, 'http.json'), 'taken');
    const lines: string[] = [];
    await writeStaged(
      staging,
      { oneDriveRoots: [] },
      [
        { file: 'summary.json', text: '{}\n' },
        { file: 'http.json', text: '{}\n' },
        { file: 'chain.json', withheld: ['long-token'] },
      ],
      (l) => lines.push(l),
    );
    expect(lines).toEqual([
      'staged: summary.json',
      'not staged: http.json',
      'withheld: chain.json (long-token)',
    ]);
  });
});
