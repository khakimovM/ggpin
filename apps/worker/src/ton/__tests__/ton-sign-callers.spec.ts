import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// K8 security audit L-b: the hot wallet signs ONLY inside TonTransferRepository.signAndStore, whose
// transaction runs every check (the K8 compromise lock and incident check first, then the clock,
// the limits and the wallet fence) before it calls `request.sign()`. A new caller of
// `TonWallet.sign` outside that path would bypass all of it, so this spec scans the worker's own
// sources (tests excluded) and fails on:
// - any `.sign` member access outside the allowlist below (a call, a method reference or a bind),
//   or a destructuring declaration that takes `sign` (also renamed: `const { sign: s } = wallet`);
// - a spread of a wallet variable (`{ ...wallet }`; it copies no prototype method, flagged anyway);
// - an allowlisted `.sign(` that is not the `sign: () => <wallet>.sign(` closure of a request;
// - the closure call `request.sign()` anywhere but after the K8 check in storeIn;
// - raw signing material outside ton-wallet.ts: `createTransfer(`, `secretKey:` or the shorthand
//   `{ seqno, secretKey }` handed to a contract, or any import of @ton/crypto (static, side-effect,
//   dynamic `import()`, `require`, a subpath) outside ton-wallet.ts and ton-mnemonic.ts.
// Limits (docs/06 K8 L-b): a source-text scan cannot follow data flow; it does not see
// `Reflect.get(wallet, 'sign')` or another computed key, a key signed with node:crypto ed25519 or
// any other library, a `//` inside a string or template literal (the comment strip cuts the line
// there), nor code outside apps/worker/src. The review of a new money path still has to catch
// those. Adding a caller here is an explicit, reviewed change.

const WORKER_SRC = join(__dirname, '../..');
const REPO = join(WORKER_SRC, '../../..');

/** The `.sign` accesses allowed, per file, with the exact count. */
const SIGN_ACCESS_ALLOWED: Readonly<Record<string, number>> = {
  // The order payout's request closure (TonSenderService.payLocked).
  'apps/worker/src/ton/ton-sender.service.ts': 1,
  // The owner's self-test request closure (signSelftest).
  'apps/worker/src/ton/ton-selftest-sign.ts': 1,
  // The one call of a request's closure, inside the signing transaction (storeIn).
  'apps/worker/src/ton/ton-transfer.repository.ts': 1,
};

const SIGN_ACCESS = new RegExp(
  [
    String.raw`(?:\.|\?\.)\s*sign\b(?!\s*:)`, // wallet.sign, wallet?.sign, .sign.bind
    String.raw`\[\s*['"\`]sign['"\`]\s*\]`, // wallet['sign']
    String.raw`\b(?:const|let|var)\s*\{[^}]*\bsign\b[^}]*\}\s*=`, // const { sign: s } = wallet
    String.raw`(?<!\$)\{\s*sign\s*[,}]`, // { sign } shorthand elsewhere
  ].join('|'),
  'g',
);
const WALLET_SPREAD = /\.\.\.\s*(?:this\s*\.\s*)?#?\w*[wW]allet\b/g;
const REQUEST_CLOSURE = /\bsign\s*:\s*\(\)\s*=>\s*(?:this\.#wallet|wallet)\s*\.\s*sign\s*\(/g;
const RAW_SIGNING = /\bcreateTransfer\s*\(|\bsecretKey\s*:|[{,]\s*secretKey\s*[,}]/;
const TON_CRYPTO =
  /(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\()\s*['"`]@ton\/crypto(?:\/[^'"`]*)?['"`]/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return name.endsWith('.ts') && !/\.(spec|e2e-spec|test)\.ts$/.test(name) ? [path] : [];
  });
}

/** Source text without comments, so prose that names `wallet.sign` does not count. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

const files = sources(WORKER_SRC).map((path) => ({
  name: relative(REPO, path).split(sep).join('/'),
  text: code(readFileSync(path, 'utf8')),
}));

const count = (text: string, pattern: RegExp): number => [...text.matchAll(pattern)].length;

describe('TonWallet.sign has allowlisted callers only (K8 security audit L-b)', () => {
  it('scans what it should (control: the wallet, the sender and the repository are read)', () => {
    expect(files.map((f) => f.name)).toEqual(
      expect.arrayContaining([
        'apps/worker/src/main.ts',
        'apps/worker/src/ton/ton-wallet.ts',
        ...Object.keys(SIGN_ACCESS_ALLOWED),
      ]),
    );
    expect(files.some((f) => f.name.includes('__tests__'))).toBe(false);
  });

  it('the patterns see a caller (control: synthetic sources)', () => {
    const seen = (text: string): number => count(code(text), SIGN_ACCESS);
    expect(seen('wallet.sign({ seqno })')).toBe(1);
    expect(seen('this.#wallet\n  .sign(transfer)')).toBe(1);
    expect(seen('const f = wallet.sign.bind(wallet)')).toBe(1);
    expect(seen("wallet['sign'](x)")).toBe(1);
    expect(seen('const { sign } = wallet')).toBe(1);
    expect(seen('maybe?.sign(x)')).toBe(1);
    expect(seen('const { sign: s } = wallet')).toBe(1);
    expect(seen('let { seqno, sign: signer } = this.wallet;')).toBe(1);
    expect(seen('var {\n  sign,\n} = wallet')).toBe(1);
    // A request's closure is an object literal, not a destructuring: not counted.
    expect(seen('const stored = await repo.signAndStore({ seqno, sign: () => build() });')).toBe(0);
    expect(count('const copy = { ...wallet };', WALLET_SPREAD)).toBe(1);
    expect(count('const copy = { ...this.#wallet, x };', WALLET_SPREAD)).toBe(1);
    expect(count('const copy = { ...hotWallet };', WALLET_SPREAD)).toBe(1);
    expect(count('const copy = { ...request };', WALLET_SPREAD)).toBe(0);
    expect(RAW_SIGNING.test('contract.createTransfer({ seqno, secretKey })')).toBe(true);
    expect(RAW_SIGNING.test('build({ secretKey, seqno })')).toBe(true);
    expect(RAW_SIGNING.test('build({ secretKey: key })')).toBe(true);
    expect(RAW_SIGNING.test('keyPair.secretKey.fill(0)')).toBe(false);
    for (const spelled of [
      "import { sign } from '@ton/crypto';",
      "import '@ton/crypto';",
      "const c = await import('@ton/crypto');",
      'const c = await import(`@ton/crypto`);',
      "const c = require('@ton/crypto');",
      "import { sign } from '@ton/crypto/dist/primitives/nacl';",
      "export { sign } from '@ton/crypto';",
    ]) {
      expect(TON_CRYPTO.test(spelled)).toBe(true);
    }
    expect(TON_CRYPTO.test("import { Address } from '@ton/core';")).toBe(false);
    expect(TON_CRYPTO.test("import x from '@ton/crypto-extra';")).toBe(false);
    expect(seen('const text = `${sign} ${amount}`;')).toBe(0);
    expect(seen('readonly sign: () => SignedTransfer; // wallet.sign() in prose')).toBe(0);
    expect(seen('/** TonWallet.sign is pure */ const x = 1;')).toBe(0);
    expect(count('sign: () =>\n  this.#wallet.sign({', REQUEST_CLOSURE)).toBe(1);
    expect(count('sign: () => other.sign({', REQUEST_CLOSURE)).toBe(0);
  });

  it('no `.sign` access outside the allowlist, and exactly the allowed count in it', () => {
    const found = Object.fromEntries(
      files.map((f) => [f.name, count(f.text, SIGN_ACCESS)] as const).filter(([, n]) => n > 0),
    );
    expect(found).toEqual(SIGN_ACCESS_ALLOWED);
  });

  it('no wallet variable is spread anywhere', () => {
    expect(files.filter((f) => count(f.text, WALLET_SPREAD) > 0).map((f) => f.name)).toEqual([]);
  });

  it('the wallet is signed with only inside a request closure handed to signAndStore', () => {
    for (const name of ['ton-sender.service.ts', 'ton-selftest-sign.ts']) {
      const file = files.find((f) => f.name === `apps/worker/src/ton/${name}`);
      expect(file && count(file.text, REQUEST_CLOSURE)).toBe(1);
      expect(file?.text).toMatch(/\.signAndStore\s*\(\s*\{/);
    }
  });

  it('the repository calls the closure once, after the K8 check of storeIn', () => {
    const repo = files.find((f) => f.name === 'apps/worker/src/ton/ton-transfer.repository.ts');
    const text = repo?.text ?? '';
    expect(count(text, /\brequest\s*\.\s*sign\s*\(\s*\)/g)).toBe(1);
    const k8 = text.indexOf('walletCompromiseRefusal(tx, request)');
    expect(k8).toBeGreaterThan(text.indexOf('private async storeIn('));
    expect(text.indexOf('request.sign()')).toBeGreaterThan(k8);
  });

  it('raw signing material lives in ton-wallet.ts only; @ton/crypto only there and in ton-mnemonic.ts', () => {
    expect(files.filter((f) => RAW_SIGNING.test(f.text)).map((f) => f.name)).toEqual([
      'apps/worker/src/ton/ton-wallet.ts',
    ]);
    expect(
      files
        .filter((f) => TON_CRYPTO.test(f.text))
        .map((f) => f.name)
        .sort(),
    ).toEqual(['apps/worker/src/ton/ton-mnemonic.ts', 'apps/worker/src/ton/ton-wallet.ts']);
  });
});
