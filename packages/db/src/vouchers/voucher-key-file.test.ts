import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadVoucherEncKeys, loadVoucherHashKey } from './index';

const dir = mkdtempSync(join(tmpdir(), 'ggpin-voucher-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const DEV = { production: false } as const;
const KEY = randomBytes(32).toString('base64');
let files = 0;
function file(text: string, mode = 0o600): string {
  files += 1;
  const path = join(dir, `key-${String(files)}`);
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
}

describe('voucher key files', () => {
  it('no variable: not configured, and no problem', () => {
    expect(loadVoucherEncKeys(undefined, DEV)).toEqual({ key: undefined, problem: null });
    expect(loadVoucherHashKey(undefined, { production: true })).toEqual({
      key: undefined,
      problem: null,
    });
  });

  it('/dev/null (the secret is not set): the same', () => {
    expect(loadVoucherEncKeys(devNull, { production: true, platform: 'linux' })).toEqual({
      key: undefined,
      problem: null,
    });
  });

  it('reads both files', () => {
    const enc = loadVoucherEncKeys(file(`1:${KEY}\n`), DEV);
    expect(enc.problem).toBeNull();
    expect(enc.key?.currentVersion).toBe(1);
    expect(enc.key?.includes(KEY)).toBe(true);
    expect(loadVoucherHashKey(file(`${KEY}\n`), DEV).key).toBeDefined();
  });

  it('a missing, empty or malformed file and a directory are problems without the path', () => {
    const paths = [join(dir, 'missing'), file(''), file('  \n'), file(KEY), dir];
    for (const path of paths) {
      const { key, problem } = loadVoucherEncKeys(path, DEV);
      expect(key).toBeUndefined();
      expect(problem).toEqual(expect.any(String));
      expect(problem).not.toContain(dir);
      expect(problem).not.toContain(KEY);
    }
  });

  it('a file others may read is refused', () => {
    // Windows reports every file as readable by all, so the POSIX rule is seen there too.
    const { key, problem } = loadVoucherEncKeys(file(`1:${KEY}`, 0o644), {
      ...DEV,
      platform: 'linux',
    });
    expect(key).toBeUndefined();
    expect(problem).toContain('0600');
  });

  it('Windows is refused in production: it cannot check the file mode', () => {
    const { key, problem } = loadVoucherEncKeys(file(`1:${KEY}`), {
      production: true,
      platform: 'win32',
    });
    expect(key).toBeUndefined();
    expect(problem).toContain('Windows');
  });
});
