import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beginCell } from '@ton/core';
import { buildTestEnv } from '../../config/__tests__/test-env';
import { TonApiKey } from '../../config/ton-api-key';
import { FakeTonGateway } from '../fake-ton.gateway';
import { buildTonGateway } from '../ton-factories';
import { RecordingTonGateway } from '../ton-recording.gateway';
import { SELFTEST_BOUNCE_SUBWALLET } from '../ton-selftest-record-steps';
import {
  TonRecordRefusedError,
  TonSelftestRecorder,
  selftestKnownValues,
  selftestRoles,
  type RecordFile,
} from '../ton-selftest-recorder';
import { w5ViewOf } from '../ton-w5';
import { dryRunTonWallet, walletContractFor } from '../ton-wallet';
import type { RequestFn, RequestLike, ResponseLike } from '../toncenter-http';
import { ToncenterGateway } from '../toncenter.gateway';

// `ton:selftest --record` (S12, Q-15) end to end without a network: toncenter's answers come from
// a fake transport (the real bounded adapter still runs and sets the X-API-Key header), the chain
// from the fake one. The staged text must hold the shapes and numbers (the "not found" answer,
// fees, `now`, `aborted`, the bounce) and none of: the API key, our addresses in full, the public key.

// Assembled at run time: a recognisable marker, not a credential.
const API_KEY = ['record', 'marker', 'api', 'key'].join('-');
const TON = 1_000_000_000n;
const NOW = 1_800_000_000;
const wallet = dryRunTonWallet('testnet');
const known = selftestKnownValues(wallet);
const roles = selftestRoles(wallet);
const LAST_HASH = Buffer.alloc(32, 0xab).toString('base64');
// toncenter v2 getAddressInformation, in the shape @ton/ton's codec accepts (as in
// toncenter.gateway.spec.ts); synthetic values.
const ADDRESS_INFO = {
  balance: '123456789',
  state: 'active',
  data: Buffer.from([1, 2, 3]).toString('base64'),
  code: '',
  last_transaction_id: { '@type': 'internal.transactionId', lt: '4700000000001', hash: LAST_HASH },
  block_id: {
    '@type': 'ton.blockIdExt',
    workchain: -1,
    shard: '-9223372036854775808',
    seqno: 42,
    root_hash: '',
    file_hash: '',
  },
  sync_utime: NOW,
};

function fakeToncenter(answer: (method: string) => { status: number; body: unknown }): RequestFn {
  return (_url, options, onResponse) => {
    const request: RequestLike = {
      on: () => request,
      end: (body) => {
        const method = String((JSON.parse(body) as { method?: unknown }).method);
        expect(JSON.stringify(options.headers)).toContain(API_KEY);
        const { status, body: data } = answer(method);
        const text = JSON.stringify(data);
        const response: ResponseLike = {
          statusCode: status,
          statusMessage: 'x',
          headers: {},
          destroy: () => undefined,
          async *[Symbol.asyncIterator]() {
            yield await Promise.resolve(Buffer.from(text));
          },
        };
        onResponse(response);
        return request;
      },
    };
    return request;
  };
}

function textOf(files: readonly RecordFile[], name: string): string {
  const file = files.find((f) => f.file === name);
  if (file === undefined || !('text' in file)) throw new Error(`${name} was not staged`);
  return file.text;
}

describe('ton:selftest --record', () => {
  it('a recorder exists for testnet only', () => {
    expect(() => new TonSelftestRecorder('mainnet')).toThrow(TonRecordRefusedError);
    expect(() => new TonSelftestRecorder('testnet')).not.toThrow();
  });

  it('records toncenter exchanges (the 404 "not found" too) without the key or full addresses', async () => {
    const recorder = new TonSelftestRecorder('testnet');
    const raw = wallet.address.toRawString();
    const gateway = new ToncenterGateway({
      endpoint: 'https://toncenter.invalid/api/v2/jsonRPC',
      apiKey: new TonApiKey(API_KEY),
      dryRun: false,
      recorder,
      transport: {
        request: fakeToncenter((method) =>
          method === 'tryLocateResultTx'
            ? { status: 404, body: { ok: false, error: `no tx for ${raw}`, code: 404 } }
            : { status: 200, body: { ok: true, result: ADDRESS_INFO } },
        ),
      },
    });
    const state = await gateway.getAccountState(wallet.address);
    expect([state.balanceNano, state.chainTime]).toEqual([123_456_789n, NOW]);
    // CR #5: the bounded transport's 404 { ok: false } is the recognised "not found" (null).
    await expect(gateway.findResultTx(wallet.address, wallet.address, 1n)).resolves.toBeNull();

    const files = recorder.files(null, new Date(NOW * 1000), roles);
    expect(files.map((f) => ('text' in f ? f.file : `withheld ${f.file}`))).toEqual([
      'summary.json',
      'http.json',
      'chain.json',
    ]);
    const http = textOf(files, 'http.json');
    expect(http).toContain('"method": "tryLocateResultTx"');
    expect(http).toContain('"status": 404');
    expect(http).toContain('"ok": false');
    expect(http).toContain('"balance": "123456789"');
    expect(http).toContain(`"sync_utime": ${String(NOW)}`);
    expect(http).not.toContain(LAST_HASH);
    expect(http).toContain('<our-wallet>');
    const all = files.map((f) => ('text' in f ? f.text : '')).join('\n');
    expect(all).not.toContain(API_KEY);
    for (const value of known) expect(all.toLowerCase()).not.toContain(value.toLowerCase());
  });

  it('records the chain facts of a bounce: fees, now, aborted, the returned value', async () => {
    const recorder = new TonSelftestRecorder('testnet');
    const fake = new FakeTonGateway({ production: false, dryRun: true });
    fake.setChainTime(NOW);
    fake.registerWallet(wallet, 10n * TON);
    const empty = walletContractFor(wallet.own.publicKey, 'testnet', SELFTEST_BOUNCE_SUBWALLET);
    fake.destination(empty.address, 'BOUNCE');
    const gateway = new RecordingTonGateway(fake, recorder);

    const view = w5ViewOf(await fake.getAccountState(wallet.address), wallet.own);
    if (!view.ready) throw new Error('the fake wallet is not ready');
    const signed = wallet.sign({
      seqno: view.seqno,
      validUntilSec: NOW + 60,
      to: empty.address,
      amountNano: TON / 100n,
      body: beginCell().storeUint(0, 32).storeStringTail('self-test').endCell(),
      bounce: true,
      deploy: view.deploy,
    });
    await gateway.sendBoc(signed.boc);
    const txs = await gateway.getTransactions(wallet.address, { limit: 10 });
    const out = txs
      .flatMap((tx) => [...tx.outMessages.values()])
      .map((m) => m.info)
      .find((info) => info.type === 'internal' && info.dest.equals(empty.address));
    if (out?.type !== 'internal') throw new Error('no outgoing message');
    const destTx = await gateway.findResultTx(wallet.address, empty.address, out.createdLt);
    expect(destTx).not.toBeNull();
    await gateway.getAccountState(wallet.address);

    const files = recorder.files(null, new Date(NOW * 1000), roles);
    const chain = textOf(files, 'chain.json');
    expect(chain).toContain('"operation": "findResultTx"');
    expect(chain).toContain('"aborted": true');
    expect(chain).toContain('"bounced": true');
    expect(chain).toContain('"totalFeesNano"');
    expect(chain).toContain(`"now": ${String(NOW)}`);
    expect(chain).toContain(`"chainTime": ${String(NOW)}`);
    expect(chain).toContain('"operation": "sendBoc"');
    for (const value of known) expect(chain.toLowerCase()).not.toContain(value.toLowerCase());
    // The signed message itself is never recorded, only its size.
    expect(chain).not.toContain(signed.bocBase64.slice(0, 40));
  });

  it('a file whose text still looks like a secret is withheld, naming rules only', () => {
    const recorder = new TonSelftestRecorder('testnet');
    // Not a mnemonic: the NATO alphabet, only the look (a dozen short lowercase words).
    const words = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima';
    recorder.exchange({
      method: 'getAddressInformation',
      params: { note: words },
      fresh: false,
      status: 200,
      body: '{}',
      error: null,
    });
    const files = recorder.files(null, new Date(NOW * 1000), roles);
    expect(files.find((f) => f.file === 'http.json')).toEqual({
      file: 'http.json',
      withheld: ['word-run'],
    });
  });

  it('SA I-4: a recorder that throws changes no answer', async () => {
    const broken = {
      exchange: () => {
        throw new Error('recorder broke');
      },
      chain: () => {
        throw new Error('recorder broke');
      },
    };
    const http = new ToncenterGateway({
      endpoint: 'https://toncenter.invalid/api/v2/jsonRPC',
      apiKey: new TonApiKey(API_KEY),
      dryRun: false,
      recorder: broken,
      transport: {
        request: fakeToncenter((method) =>
          method === 'tryLocateResultTx'
            ? { status: 404, body: { ok: false, error: 'not found', code: 404 } }
            : { status: 200, body: { ok: true, result: ADDRESS_INFO } },
        ),
      },
    });
    expect((await http.getAccountState(wallet.address)).balanceNano).toBe(123_456_789n);
    await expect(http.findResultTx(wallet.address, wallet.address, 1n)).resolves.toBeNull();
    const fake = new FakeTonGateway({ production: false, dryRun: true });
    fake.registerWallet(wallet, TON);
    const chain = new RecordingTonGateway(fake, broken);
    expect(await chain.getBalance(wallet.address)).toBe(TON);
    fake.failNext('getBalance', 1, 'TIMEOUT');
    await expect(chain.getBalance(wallet.address)).rejects.toMatchObject({ reason: 'TIMEOUT' });
  });

  it('SA I-3: buildTonGateway takes a recorder only for a testnet tool, never in production', () => {
    const recorder = new TonSelftestRecorder('testnet');
    const env = buildTestEnv();
    expect(env.TON_NETWORK).toBe('testnet');
    expect(() => buildTonGateway(env, wallet, recorder)).not.toThrow();
    expect(() => buildTonGateway({ ...env, NODE_ENV: 'production' }, wallet, recorder)).toThrow(
      'never in production',
    );
    expect(() => buildTonGateway({ ...env, TON_NETWORK: 'mainnet' }, wallet, recorder)).toThrow(
      'testnet tool',
    );
  });

  it('SA I-3: the worker module builds its gateway with two arguments, never a recorder', () => {
    const source = readFileSync(join(__dirname, '..', 'ton.module.ts'), 'utf8');
    const calls = [...source.matchAll(/buildTonGateway\(([^)]*)\)/g)];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      const args = (call[1] ?? '')
        .split(',')
        .map((a) => a.trim())
        .filter((a) => a !== '');
      expect(args).toEqual(['config', 'wallet']);
    }
  });
});
