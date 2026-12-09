import type { Address, Transaction } from '@ton/core';
import { rawAddress } from './ton-address';
import {
  TonGatewayError,
  type TonAccountState,
  type TonChainWitness,
  type TonGateway,
  type TonGatewayOperation,
  type TxPage,
} from './ton-gateway';
import { recordStateFacts, recordTxFacts } from './ton-record-facts';

// The chain side of `ton:selftest --record` (S12, plan Q-15): a TonGateway that answers exactly
// as the one it wraps and hands what it saw to a recorder - account states (chain time, balance,
// last transaction), every transaction it returned (fees, `now`, `aborted`, phases, bounce flags)
// and whether findResultTx found one. A failure is recorded by its operation and coarse reason
// and thrown on unchanged. sendBoc records the size of the message only, never its bytes.

export interface TonChainRecord {
  readonly operation: TonGatewayOperation;
  /** True for the fresh-connection reads that confirm an EXPIRY observation. */
  readonly fresh: boolean;
  /** What was asked (addresses raw; the sanitizer shortens them). */
  readonly input: Record<string, unknown>;
  /** What came back, as plain facts; null when the call failed. */
  readonly output: unknown;
  /** The TonGatewayError reason (or `unknown`) when the call failed. */
  readonly error: string | null;
}

export interface TonChainRecorder {
  chain(entry: TonChainRecord): void;
}

const reasonOf = (error: unknown): string =>
  error instanceof TonGatewayError ? error.reason : 'unknown';

class RecordingWitness implements TonChainWitness {
  constructor(
    protected readonly inner: TonChainWitness,
    protected readonly recorder: TonChainRecorder,
    protected readonly fresh: boolean,
  ) {}

  protected async seen<T>(
    operation: TonGatewayOperation,
    input: Record<string, unknown>,
    call: () => Promise<T>,
    facts: (value: T) => unknown,
  ): Promise<T> {
    const { fresh } = this;
    let value: T;
    try {
      value = await call();
    } catch (error) {
      this.quietly(() => ({ operation, fresh, input, output: null, error: reasonOf(error) }));
      throw error;
    }
    // Recording never changes the answer (SA I-4): facts that cannot be read are noted, and a
    // recorder that fails is ignored.
    this.quietly(() => {
      let output: unknown;
      try {
        output = facts(value);
      } catch {
        output = { unreadable: true };
      }
      return { operation, fresh, input, output, error: null };
    });
    return value;
  }

  private quietly(entry: () => TonChainRecord): void {
    try {
      this.recorder.chain(entry());
    } catch {
      // the call goes unrecorded; the caller still gets exactly what the chain answered
    }
  }

  getAccountState(address: Address): Promise<TonAccountState> {
    return this.seen(
      'getAccountState',
      { address: rawAddress(address) },
      () => this.inner.getAccountState(address),
      recordStateFacts,
    );
  }

  getTransactions(address: Address, page: TxPage): Promise<readonly Transaction[]> {
    const input = {
      address: rawAddress(address),
      limit: page.limit,
      at: page.at === undefined ? null : { lt: page.at.lt, hash: page.at.hash },
    };
    return this.seen(
      'getTransactions',
      input,
      () => this.inner.getTransactions(address, page),
      (txs) => txs.map(recordTxFacts),
    );
  }
}

export class RecordingTonGateway extends RecordingWitness implements TonGateway {
  readonly #gateway: TonGateway;

  constructor(gateway: TonGateway, recorder: TonChainRecorder) {
    super(gateway, recorder, false);
    this.#gateway = gateway;
  }

  getBalance(address: Address): Promise<bigint> {
    return this.seen(
      'getBalance',
      { address: rawAddress(address) },
      () => this.#gateway.getBalance(address),
      (balance) => ({ balanceNano: balance }),
    );
  }

  sendBoc(boc: Buffer): Promise<void> {
    return this.seen(
      'sendBoc',
      { bytes: boc.length },
      () => this.#gateway.sendBoc(boc),
      () => ({ taken: true }),
    );
  }

  freshConnection(): TonChainWitness {
    return new RecordingWitness(this.#gateway.freshConnection(), this.recorder, true);
  }

  findResultTx(
    source: Address,
    destination: Address,
    createdLt: bigint,
  ): Promise<Transaction | null> {
    const input = { source: rawAddress(source), destination: rawAddress(destination), createdLt };
    return this.seen(
      'findResultTx',
      input,
      () => this.#gateway.findResultTx(source, destination, createdLt),
      (tx) => (tx === null ? { found: false } : { found: true, tx: recordTxFacts(tx) }),
    );
  }
}
