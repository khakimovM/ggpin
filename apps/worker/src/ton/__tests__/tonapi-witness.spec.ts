import { Address, Cell, beginCell, type Message, type Transaction } from '@ton/core';
import { TonWitnessKey } from '../../config/ton-witness-env';
import { buildTx, genericDescription } from '../fake-ton-chain';
import { TonGatewayError } from '../ton-gateway';
import { TONAPI_MAX_LAG_SEC, TonapiWitness, type WitnessFetch } from '../tonapi-witness';

// The D-60 (2) tonapi witness against SYNTHETIC answers shaped by tonapi's OpenAPI spec (no
// network: an injected fetch stands in for the HTTP layer, the role nock plays elsewhere; nock is
// not a dependency of this repo). Fail-closed: anything unreadable or self-contradicting throws a
// TonGatewayError (the reader waits, never EXPIRED).

const WALLET = Address.parse(`0:${'ab'.repeat(32)}`);
const OTHER = Address.parse(`0:${'cd'.repeat(32)}`);
const KEY = 'synthetic-witness-key-0000';
const ENDPOINT = 'https://tonapi.io';

function txOf(account: Address, lt: bigint, prev: Transaction | null): Transaction {
  const inMessage: Message = {
    info: { type: 'external-in', dest: account, importFee: 0n },
    body: Cell.EMPTY,
  };
  return buildTx({
    account,
    lt,
    now: 1_900_000_000,
    prev,
    inMessage,
    outMessages: [],
    fee: 1n,
    description: genericDescription(),
  });
}

const t1 = txOf(WALLET, 100n, null);
const t2 = txOf(WALLET, 200n, t1);
const stated = (tx: Transaction) => ({
  hash: tx.hash().toString('hex'),
  lt: Number(tx.lt),
  raw: tx.raw.toBoc().toString('hex'),
  account: { address: WALLET.toRawString() },
  utime: tx.now,
});
const DATA = beginCell().storeUint(7, 32).endCell().toBoc().toString('hex');

interface Script {
  heads?: readonly unknown[];
  account?: unknown;
  transactions?: unknown;
  status?: number;
}

function fakeFetch(script: Script) {
  const calls: { url: string; init: RequestInit }[] = [];
  const heads = [
    ...(script.heads ?? [
      { seqno: 10, gen_utime: 1_900_000_100 },
      { seqno: 11, gen_utime: 1_900_000_105 },
    ]),
  ];
  const fn: WitnessFetch = (url, init) => {
    calls.push({ url, init });
    let body: unknown;
    if (url.endsWith('/masterchain-head')) body = heads.shift();
    else if (url.includes('/transactions')) body = script.transactions;
    else body = script.account;
    return Promise.resolve(new Response(JSON.stringify(body), { status: script.status ?? 200 }));
  };
  return { fn, calls };
}

const ACCOUNT = {
  address: WALLET.toRawString(),
  balance: 5_000_000_000,
  status: 'active',
  last_transaction_lt: 200,
  last_transaction_hash: t2.hash().toString('hex'),
  data: DATA,
  storage: {},
  extra: 'tonapi adds fields freely',
};

function witness(script: Script) {
  const fake = fakeFetch(script);
  const w = new TonapiWitness({
    witness: { endpoint: ENDPOINT, key: new TonWitnessKey(KEY) },
    fetch: fake.fn,
  });
  return { w, calls: fake.calls };
}

async function expectGatewayError(run: Promise<unknown>, reason: string): Promise<void> {
  const error: unknown = await run.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(TonGatewayError);
  expect(error).toMatchObject({ reason });
  // Never the key in a message.
  expect(String(error)).not.toContain(KEY);
}

describe('TonapiWitness.getAccountState', () => {
  it('reads head, account, head; chainTime is the FIRST head minus the lag bound; Bearer key; no redirects', async () => {
    const { w, calls } = witness({ account: ACCOUNT });
    const state = await w.getAccountState(WALLET);
    expect(state).toEqual({
      status: 'active',
      balanceNano: 5_000_000_000n,
      data: Buffer.from(DATA, 'hex'),
      chainTime: 1_900_000_100 - TONAPI_MAX_LAG_SEC,
      lastTx: { lt: 200n, hash: t2.hash().toString('hex') },
    });
    expect(calls.map((c) => c.url)).toEqual([
      `${ENDPOINT}/v2/blockchain/masterchain-head`,
      `${ENDPOINT}/v2/blockchain/accounts/${encodeURIComponent(WALLET.toRawString())}`,
      `${ENDPOINT}/v2/blockchain/masterchain-head`,
    ]);
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['authorization']).toBe(`Bearer ${KEY}`);
    expect(calls[0]?.init.redirect).toBe('error');
  });

  it('an account without transactions has no lastTx', async () => {
    const { w } = witness({
      account: { ...ACCOUNT, status: 'uninit', last_transaction_lt: 0, data: undefined },
    });
    await expect(w.getAccountState(WALLET)).resolves.toMatchObject({
      status: 'uninitialized',
      lastTx: null,
      data: null,
    });
  });

  it.each([
    [
      'a head that went backwards',
      {
        heads: [
          { seqno: 11, gen_utime: 5 },
          { seqno: 10, gen_utime: 6 },
        ],
        account: ACCOUNT,
      },
    ],
    ['another account', { account: { ...ACCOUNT, address: OTHER.toRawString() } }],
    ['nonexist', { account: { ...ACCOUNT, status: 'nonexist' } }],
    ['an unknown status', { account: { ...ACCOUNT, status: 'deleted' } }],
    ['an active account without data', { account: { ...ACCOUNT, data: undefined } }],
    ['data that is no BOC', { account: { ...ACCOUNT, data: 'abcd' } }],
    ['a last lt without its hash', { account: { ...ACCOUNT, last_transaction_hash: undefined } }],
    ['an lt past 2^53', { account: { ...ACCOUNT, last_transaction_lt: 2 ** 53 } }],
    ['a balance as a string', { account: { ...ACCOUNT, balance: '5000000000' } }],
    [
      'a head without gen_utime',
      { heads: [{ seqno: 1 }, { seqno: 2, gen_utime: 3 }], account: ACCOUNT },
    ],
  ] as const)('%s: MALFORMED (never a state)', async (_, script) => {
    await expectGatewayError(witness(script).w.getAccountState(WALLET), 'MALFORMED');
  });

  it('a non-200 answer is HTTP; a network failure NETWORK', async () => {
    await expectGatewayError(
      witness({ account: ACCOUNT, status: 429 }).w.getAccountState(WALLET),
      'HTTP',
    );
    const failing = new TonapiWitness({
      witness: { endpoint: ENDPOINT, key: new TonWitnessKey(KEY) },
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    await expectGatewayError(failing.getAccountState(WALLET), 'NETWORK');
  });

  it('a body over the size cap is MALFORMED', async () => {
    const w = new TonapiWitness({
      witness: { endpoint: ENDPOINT, key: new TonWitnessKey(KEY) },
      fetch: () => Promise.resolve(new Response('x'.repeat(100), { status: 200 })),
      maxBytes: 10,
    });
    await expectGatewayError(w.getAccountState(WALLET), 'MALFORMED');
  });
});

describe('TonapiWitness.getTransactions', () => {
  it('parses the raw BOCs itself, newest first; `at` becomes before_lt = lt + 1', async () => {
    const { w, calls } = witness({ transactions: { transactions: [stated(t2), stated(t1)] } });
    const txs = await w.getTransactions(WALLET, {
      limit: 2,
      at: { lt: 200n, hash: t2.hash().toString('hex') },
    });
    expect(txs.map((tx) => tx.hash().toString('hex'))).toEqual([
      t2.hash().toString('hex'),
      t1.hash().toString('hex'),
    ]);
    const url = new URL(calls[0]?.url ?? '');
    expect(url.pathname).toBe(
      `/v2/blockchain/accounts/${encodeURIComponent(WALLET.toRawString())}/transactions`,
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: '2',
      sort_order: 'desc',
      before_lt: '201',
    });
  });

  it.each([
    [
      'a stated hash that is not the BOC hash',
      { transactions: [{ ...stated(t2), hash: 'ee'.repeat(32) }] },
    ],
    ['a stated lt that is not the BOC lt', { transactions: [{ ...stated(t2), lt: 201 }] }],
    ['another account', { transactions: [stated(txOf(OTHER, 200n, null))] }],
    ['an oldest-first page', { transactions: [stated(t1), stated(t2)] }],
    ['raw that is no BOC', { transactions: [{ ...stated(t2), raw: 'abcd' }] }],
    ['more than asked', { transactions: [stated(t2), stated(t1), stated(t1)] }],
    ['no transactions key', { txs: [] }],
  ] as const)('%s: MALFORMED', async (_, body) => {
    await expectGatewayError(
      witness({ transactions: body }).w.getTransactions(WALLET, { limit: 2 }),
      'MALFORMED',
    );
  });

  it('a page that does not start AT the anchor, or is empty with an anchor: MALFORMED', async () => {
    const at = { lt: 200n, hash: t2.hash().toString('hex') };
    await expectGatewayError(
      witness({ transactions: { transactions: [stated(t1)] } }).w.getTransactions(WALLET, {
        limit: 2,
        at,
      }),
      'MALFORMED',
    );
    await expectGatewayError(
      witness({ transactions: { transactions: [] } }).w.getTransactions(WALLET, { limit: 2, at }),
      'MALFORMED',
    );
  });

  it('an empty page without an anchor is an empty list; a limit past 1000 is refused unasked', async () => {
    await expect(
      witness({ transactions: { transactions: [] } }).w.getTransactions(WALLET, { limit: 5 }),
    ).resolves.toEqual([]);
    const { w, calls } = witness({});
    await expectGatewayError(w.getTransactions(WALLET, { limit: 1001 }), 'REFUSED');
    expect(calls).toHaveLength(0);
  });
});
