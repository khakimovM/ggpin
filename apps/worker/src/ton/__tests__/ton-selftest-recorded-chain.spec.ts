import { randomBytes } from 'node:crypto';
import { TON_BOUNCE_FEE_MAX_NANO } from '@repo/shared';
import { Address, beginCell, type Transaction } from '@ton/core';
import type { TonClientParameters } from '@ton/ton';
import { FAKE_BOUNCE_COST_NANO, FakeTonGateway } from '../fake-ton.gateway';
import { rawAddress } from '../ton-address';
import { TonChainReader } from '../ton-chain-reader';
import { recordTxFacts } from '../ton-record-facts';
import { DEFAULT_DEST_GRACE_SEC, type TonTiming } from '../ton-tokens';
import type { StoredTransfer } from '../ton-transfer.repository';
import { dryRunTonWallet, type TonWallet } from '../ton-wallet';
import { TonHttpStatusError } from '../toncenter-http';
import { ToncenterGateway } from '../toncenter.gateway';
import {
  at,
  chainOf,
  httpOf,
  listOf,
  plain,
  recordOf,
  recordedChain,
} from './ton-selftest-recorded.fixtures';

// The fake chain against the owner's testnet record (S12, 2026-12-10): its transactions for a
// plain payout (B) and a bounce at an empty account (C) carry the fees and phases the real chain
// showed, the settled numbers (bounce ceiling, destination grace) hold against the record, and
// the probe's 500 is a WAIT through the reader however long it lasts.

const SENT = 10_000_000n; // B and C sent 0.01 TON
const NOW = 1_800_000_000;

/** The fake chain, except that the destination lookup goes to toncenter (here: a recorded answer). */
class LookupVia extends FakeTonGateway {
  constructor(private readonly lookup: ToncenterGateway) {
    super({ production: false, dryRun: true });
  }

  override findResultTx(source: Address, destination: Address, createdLt: bigint) {
    return this.lookup.findResultTx(source, destination, createdLt);
  }
}

/** The recorded transaction `findResultTx` found with these labels (not the probe, which found none). */
function foundTx(source: string, destination: string): unknown {
  const entry = chainOf('findResultTx').find(
    (e) => e.input.source === source && e.input.destination === destination && e.output !== null,
  );
  expect(at(entry?.output, 'found')).toBe(true);
  return at(entry?.output, 'tx');
}

/** Our recorded transaction whose out message went to `destination` (the last listing). */
function ourTx(destination: string): unknown {
  const [last] = chainOf('getTransactions').slice(-1);
  const tx = listOf(last?.output).find((t) =>
    listOf(at(t, 'outMessages')).some((m) => at(m, 'dest') === destination),
  );
  if (tx === undefined) throw new Error(`no recorded transaction of ours to ${destination}`);
  return tx;
}

/** What the record must match: fees, statuses, phases, message values and flags. */
function shapeOf(
  facts: unknown,
  options: { storage?: boolean; forwardIn?: boolean; statuses?: boolean } = {},
) {
  const tx = recordOf(plain(facts));
  const description = recordOf(tx.description);
  const message = (m: unknown) => {
    const { type, valueNano, bounce, bounced, forwardFee, importFee } = recordOf(m);
    return {
      type,
      valueNano,
      bounce,
      bounced,
      importFee,
      ...(options.forwardIn === false ? {} : { forwardFee }),
    };
  };
  const { storageFees, ...phases } = description;
  return {
    totalFeesNano: tx.totalFeesNano,
    ...(options.statuses === false ? {} : { oldStatus: tx.oldStatus, endStatus: tx.endStatus }),
    description: options.storage === false ? phases : { ...phases, storageFees },
    inMessage: message(tx.inMessage),
    outMessages: listOf(tx.outMessages).map(message),
  };
}

describe('the fake chain and the settled numbers against the testnet record (S12)', () => {
  let gateway: FakeTonGateway;
  let wallet: TonWallet;
  let payee: Address;

  beforeEach(() => {
    gateway = new FakeTonGateway({ production: false, dryRun: true });
    gateway.setChainTime(NOW);
    wallet = dryRunTonWallet('testnet');
    gateway.registerWallet(wallet, 2_000_000_000n);
    payee = new Address(0, randomBytes(32));
  });

  async function pay(bounce: boolean): Promise<ReturnType<TonWallet['sign']>> {
    const signed = wallet.sign({
      seqno: 0,
      validUntilSec: NOW + 60,
      to: payee,
      amountNano: SENT,
      body: beginCell().storeUint(0, 32).storeStringTail('selftest').endCell(),
      bounce,
      deploy: false,
    });
    await gateway.sendBoc(signed.boc);
    return signed;
  }

  const txs = (address: Address): readonly Transaction[] => gateway.transactionsOf(address);

  it('a bounce at an empty account: our send, its abort and our return are shaped as recorded (C)', async () => {
    gateway.destination(payee, 'BOUNCE');
    await pay(true);
    const [ours, returned] = txs(wallet.address);
    const [aborted] = txs(payee);
    if (ours === undefined || returned === undefined || aborted === undefined) {
      throw new Error('expected the three transactions of a bounce');
    }
    // The storage fee depends on the account's age (1 nanoTON recorded): not modelled.
    expect(shapeOf(recordTxFacts(ours), { storage: false })).toEqual(
      shapeOf(ourTx('<subwallet-2>'), { storage: false }),
    );
    expect(shapeOf(recordTxFacts(aborted))).toEqual(
      shapeOf(foundTx('<our-wallet>', '<subwallet-2>')),
    );
    expect(shapeOf(recordTxFacts(returned))).toEqual(
      shapeOf(foundTx('<subwallet-2>', '<our-wallet>')),
    );
  });

  it('a plain payout: the payee processes it with the recorded fees and phases (B)', async () => {
    await pay(false);
    const [processed] = txs(payee);
    if (processed === undefined) throw new Error('expected the payee transaction');
    // B deployed subwallet 1 (a StateInit: other statuses and forward fee); payees never are.
    const options = { forwardIn: false, statuses: false };
    expect(shapeOf(recordTxFacts(processed), options)).toEqual(
      shapeOf(foundTx('<our-wallet>', '<subwallet-1>'), options),
    );
  });

  it('the bounce ceiling: the recorded cost is the fake cost, about 150 times under the ceiling', () => {
    const back = recordOf(foundTx('<subwallet-2>', '<our-wallet>'));
    const returned = BigInt(String(at(back, 'inMessage', 'valueNano')));
    const phase = recordOf(at(foundTx('<our-wallet>', '<subwallet-2>'), 'description', 'bounce'));
    const cost = SENT - returned;
    expect(cost).toBe(66_667n);
    expect(cost).toBe(BigInt(String(phase.messageFees)) + BigInt(String(phase.forwardFees)));
    expect(FAKE_BOUNCE_COST_NANO).toBe(cost);
    expect(TON_BOUNCE_FEE_MAX_NANO).toBe(10_000_000n); // 0.01 TON
    expect(TON_BOUNCE_FEE_MAX_NANO / cost).toBe(149n);
    expect(SENT - TON_BOUNCE_FEE_MAX_NANO).toBeLessThan(returned);
  });

  it('destGraceSec: B and C found their destination on the first look, 3 chain seconds in', () => {
    const lags: number[] = [];
    for (const entry of chainOf('findResultTx').filter((e) => e.input.createdLt !== '1')) {
      expect(at(entry.output, 'found')).toBe(true); // no real "not found" in B or C
      const before = recordedChain.filter(
        (e) => e.operation === 'getAccountState' && e.atMs < entry.atMs,
      );
      const chainTime = Number(at(before.at(-1)?.output, 'chainTime'));
      lags.push(chainTime - Number(at(entry.output, 'tx', 'now')));
    }
    expect(lags).toEqual([3, 3, 3]);
    expect(DEFAULT_DEST_GRACE_SEC).toBeGreaterThanOrEqual(5 * Math.max(...lags));
  });

  it("the probe's LITE_SERVER_NOTREADY through the reader: a WAIT, also long past the grace", async () => {
    const [probe] = httpOf('tryLocateResultTx').filter((e) => e.status === 500);
    const notReady: NonNullable<TonClientParameters['httpAdapter']> = () =>
      Promise.reject(new TonHttpStatusError(500, JSON.stringify(probe?.body)));
    const toncenter = new ToncenterGateway({
      endpoint: 'https://toncenter.invalid/api/v2/jsonRPC',
      dryRun: false,
      httpAdapter: notReady,
    });
    // The fake chain for everything, toncenter's recorded 500 for the destination lookup.
    gateway = new LookupVia(toncenter);
    gateway.setChainTime(NOW);
    gateway.registerWallet(wallet, 2_000_000_000n);
    const timing: TonTiming = {
      pollMs: 10,
      destGraceSec: DEFAULT_DEST_GRACE_SEC,
      confirmTimeoutMs: 180_000,
      lockTtlMs: 120_000,
      maxClockSkewSec: 60,
      expiryGapSec: 30,
    };
    const reader = new TonChainReader(gateway, wallet, timing, []);
    const signed = await pay(true);
    const transfer: StoredTransfer = {
      id: 't0',
      purpose: 'ORDER',
      attemptId: 'a1',
      network: 'testnet',
      walletAddress: wallet.rawAddress,
      seqno: 0,
      validUntil: new Date((NOW + 60) * 1_000),
      toAddress: rawAddress(payee),
      amountNanoTon: SENT,
      payloadHash: signed.payloadHash,
      extMsgHash: signed.extMsgHash,
      status: 'SIGNED',
      txHash: null,
      createdAt: new Date(NOW * 1_000),
    };
    const dbLate = () => Promise.resolve((NOW + 3_600) * 1_000);
    for (const later of [0, DEFAULT_DEST_GRACE_SEC + 1, 600]) {
      gateway.setChainTime(NOW + later);
      expect(await reader.examine(transfer, dbLate)).toEqual({ kind: 'WAIT', detail: 'GATEWAY' });
    }
  });
});
