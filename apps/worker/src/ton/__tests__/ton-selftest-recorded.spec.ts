import { randomBytes } from 'node:crypto';
import { Address, beginCell } from '@ton/core';
import type { TonClientParameters } from '@ton/ton';
import { FakeTonGateway } from '../fake-ton.gateway';
import { TonGatewayError } from '../ton-gateway';
import { TonHttpStatusError } from '../toncenter-http';
import { ToncenterGateway, isToncenterNotFound } from '../toncenter.gateway';
import { dryRunTonWallet } from '../ton-wallet';
import {
  FIXTURE_FILES,
  at,
  chainOf,
  fixtureText,
  httpOf,
  listOf,
  materialized,
  recordOf,
  recordedSummary,
} from './ton-selftest-recorded.fixtures';

// The real gateway reads every recorded toncenter answer of the owner's testnet run (S12,
// 2026-12-10) through TonClient's own codec: what it returned then is what it returns now, and
// the two failures of the run (A's refused late message, the probe's LITE_SERVER_NOTREADY) stay
// errors - a WAIT for the reader, never "not found" (never a delivery by the grace, never EXPIRED).

type Adapter = NonNullable<TonClientParameters['httpAdapter']>;
type AdapterConfig = Parameters<Adapter>[0];

const ADDRESS = new Address(0, Buffer.alloc(32, 7));

function gatewayAnswering(body: unknown) {
  const adapter: Adapter = (config: AdapterConfig) =>
    Promise.resolve({ data: body, status: 200, statusText: 'OK', headers: {}, config });
  return toncenter(adapter);
}

function gatewayFailing(status: number, body: unknown) {
  // The bounded transport's own error for a non-2xx answer, with the raw body (toncenter-http.ts).
  return toncenter(() => Promise.reject(new TonHttpStatusError(status, JSON.stringify(body))));
}

function toncenter(adapter: Adapter) {
  return new ToncenterGateway({
    endpoint: 'https://toncenter.invalid/api/v2/jsonRPC',
    dryRun: false,
    httpAdapter: adapter,
  });
}

async function failureOf(promise: Promise<unknown>): Promise<TonGatewayError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof TonGatewayError)) throw new Error('expected a TonGatewayError');
  return error;
}

/** BOCs of real transactions (the record keeps only their length): the fake chain's. */
async function someTransactionBocs(count: number): Promise<string[]> {
  const gateway = new FakeTonGateway({ production: false, dryRun: true });
  const wallet = dryRunTonWallet('testnet');
  gateway.registerWallet(wallet, 1_000_000_000n);
  for (let seqno = 0; seqno < count; seqno += 1) {
    const signed = wallet.sign({
      seqno,
      validUntilSec: gateway.chainTime + 60,
      to: new Address(0, randomBytes(32)),
      amountNano: 10_000_000n,
      body: beginCell().storeUint(0, 32).storeStringTail('selftest').endCell(),
      bounce: false,
      deploy: false,
    });
    await gateway.sendBoc(signed.boc);
  }
  return gateway.transactionsOf(wallet.address).map((tx) => tx.raw.toBoc().toString('base64'));
}

function withBocs(entry: unknown, bocs: readonly string[]): unknown {
  const body = recordOf(materialized(entry));
  const result = body.result;
  if (Array.isArray(result)) {
    return { ...body, result: result.map((tx, i) => ({ ...recordOf(tx), data: bocs[i] })) };
  }
  return { ...body, result: { ...recordOf(result), data: bocs[0] } };
}

describe('the testnet record (S12, 2026-12-10) through the real gateway', () => {
  it('is the sanitized testnet record: no full address, hash, key or BOC', () => {
    expect(recordedSummary).toMatchObject({ network: 'testnet', finished: true, ok: true });
    expect(recordedSummary.steps.map((s) => [s.step, s.status])).toEqual([
      ['NOT_FOUND_PROBE', null],
      ['EXPIRED_PROOF', 'EXPIRED'],
      ['TRANSFER', 'CONFIRMED'],
      ['BOUNCE', 'BOUNCED'],
    ]);
    for (const name of FIXTURE_FILES) {
      const text = fixtureText(name);
      expect(text).not.toMatch(/[0-9a-f]{64}/i); // a raw address or a hex hash
      expect(text).not.toMatch(/-?\d:[0-9a-f]{16,}/i); // a raw address, even a cut one
      expect(text).not.toMatch(/[A-Za-z0-9+/_-]{40,}/); // a friendly address, base64 hash or BOC
      expect(text).not.toMatch(/\b[a-z]{3,8}( [a-z]{3,8}){11,}\b/); // mnemonic-like word run
    }
  });

  it('getAddressInformation (uninitialized and active) reads into the facts the run recorded', async () => {
    const answers = httpOf('getAddressInformation');
    const facts = chainOf('getAccountState');
    expect(answers).toHaveLength(facts.length);
    const states = new Set<unknown>();
    for (const [index, answer] of answers.entries()) {
      const state = await gatewayAnswering(materialized(answer.body)).getAccountState(ADDRESS);
      const recorded = recordOf(facts[index]?.output);
      states.add(state.status);
      expect({
        status: state.status,
        balanceNano: state.balanceNano.toString(),
        chainTime: state.chainTime,
        lastTxLt: state.lastTx?.lt.toString(),
      }).toEqual({
        status: recorded.status,
        balanceNano: recorded.balanceNano,
        chainTime: recorded.chainTime,
        lastTxLt: at(recorded, 'lastTx', 'lt'),
      });
      if (recorded.dataBytes === null) expect(state.data).toBeNull();
    }
    expect([...states].sort()).toEqual(['active', 'uninitialized']);
  });

  it('getTransactions with the bounce of C (4 transactions) passes the codec', async () => {
    const [answer] = httpOf('getTransactions').slice(-1);
    const recorded = listOf(at(answer?.body, 'result'));
    expect(recorded).toHaveLength(4);
    // The newest is our wallet taking the bounced value back (the in-message is `bounced`).
    expect(at(recorded[0], 'in_msg', 'value')).toBe('9933333');
    const bocs = await someTransactionBocs(4);
    const txs = await gatewayAnswering(withBocs(answer?.body, bocs)).getTransactions(ADDRESS, {
      limit: 100,
    });
    expect(txs).toHaveLength(4);
  });

  it('tryLocateResultTx found (B, C and the return of C): 200 answers read as transactions', async () => {
    const found = httpOf('tryLocateResultTx').filter((entry) => entry.status === 200);
    expect(found).toHaveLength(3);
    const [boc] = await someTransactionBocs(1);
    if (boc === undefined) throw new Error('expected a BOC');
    for (const entry of found) {
      const tx = await gatewayAnswering(withBocs(entry.body, [boc])).findResultTx(
        ADDRESS,
        ADDRESS,
        1n,
      );
      expect(tx).not.toBeNull();
    }
  });

  it('the probe: HTTP 500 LITE_SERVER_NOTREADY is an error (a WAIT), never "not found"', async () => {
    const [probe] = httpOf('tryLocateResultTx').filter((entry) => entry.status !== 200);
    expect(probe).toMatchObject({ status: 500, params: { created_lt: '1' } });
    expect(String(at(probe?.body, 'error'))).toContain('LITE_SERVER_NOTREADY');
    expect(isToncenterNotFound(new TonHttpStatusError(500, JSON.stringify(probe?.body)))).toBe(
      false,
    );
    const error = await failureOf(
      gatewayFailing(500, probe?.body).findResultTx(ADDRESS, ADDRESS, 1n),
    );
    expect([error.operation, error.reason]).toEqual(['findResultTx', 'HTTP']);
    // The recorder saw the same: no transaction, an HTTP failure.
    expect(chainOf('findResultTx')[0]).toMatchObject({ output: null, error: 'HTTP' });
  });

  it("A's late message: sendBoc HTTP 500 (exit code 136) is an error, never a send", async () => {
    const [refused] = httpOf('sendBoc').filter((entry) => entry.status !== 200);
    expect(refused?.status).toBe(500);
    expect(String(at(refused?.body, 'error'))).toContain('exitcode=136');
    const error = await failureOf(gatewayFailing(500, refused?.body).sendBoc(Buffer.alloc(8)));
    expect([error.operation, error.reason]).toEqual(['sendBoc', 'HTTP']);
    const taken = httpOf('sendBoc').filter((entry) => entry.status === 200);
    expect(taken).toHaveLength(2); // B and C
    for (const entry of taken) {
      await expect(gatewayAnswering(entry.body).sendBoc(Buffer.alloc(8))).resolves.toBeUndefined();
    }
  });
});
