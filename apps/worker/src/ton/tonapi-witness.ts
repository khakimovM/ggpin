import { Address, Cell, loadTransaction, type Transaction } from '@ton/core';
import type { z } from 'zod';
import type { TonWitnessConfig } from '../config/ton-witness-env';
import {
  TonGatewayError,
  type TonAccountState,
  type TonChainWitness,
  type TonGatewayOperation,
  type TxPage,
} from './ton-gateway';
import { MasterchainHeadSchema, RawAccountSchema, TransactionsSchema } from './tonapi-schemas';

// The D-60 (2) second chain source (owner 2026-12-02, Q-6): tonapi over plain fetch (no new
// dependency), read ONLY by the EXPIRED proof (TonChainReader.witnessVerdict) and its kin. It never
// sends anything. Fail-closed: every answer we cannot read, or that contradicts itself, is a
// TonGatewayError, which the reader turns into WAIT (never EXPIRED; past the confirm timeout the
// order is NEEDS_REVIEW). The API key is sent as `Authorization: Bearer` and never logged: errors
// carry the operation and a coarse reason only.
//
// The chain time of an account state (owner's design, stage 2 fix): tonapi's raw account has no
// block time, so the masterchain head is read BEFORE the account and again AFTER it; the state's
// chainTime is the FIRST head's `gen_utime` minus TONAPI_MAX_LAG_SEC. A head that went backwards
// between the two reads (a load balancer switched to a lagging node) is MALFORMED. A replica whose
// account view lags further is caught by the reader: the witness's last transaction must equal
// the primary's anchor (ton-chain-reader.ts witnessVerdict), else WAIT.
//
// Transactions are parsed HERE from tonapi's `raw` (hex BOC) with @ton/core, and their hash and lt
// must equal the ones tonapi states (ton-gateway.ts contract, S9f audit I-4); each must be the
// account's own.

export type WitnessFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface TonapiWitnessOptions {
  readonly witness: TonWitnessConfig;
  /** Tests inject a fake (no network); production uses Node's fetch. */
  readonly fetch?: WitnessFetch;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

/**
 * How far tonapi's account view may lag its masterchain head (stage 2 fix, CR #1 / SA M-2). The
 * spec's raw account has no block time; its liteserver account state names a block, but that
 * answer's shape is not verified yet, so the state's chain time is the head's minus this. The
 * reader also requires the witness's last transaction to equal the primary's anchor.
 */
export const TONAPI_MAX_LAG_SEC = 60;

/** A transactions page of 100 is a few hundred kilobytes; 2 MiB stops a flood. */
export const TONAPI_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
/** tonapi's documented maximum page (`limit` maximum 1000); the scan asks for far less. */
const MAX_PAGE = 1_000;

export class TonapiWitness implements TonChainWitness {
  private readonly fetchFn: WitnessFetch;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;

  constructor(private readonly options: TonapiWitnessOptions) {
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxBytes = options.maxBytes ?? TONAPI_MAX_RESPONSE_BYTES;
  }

  async getAccountState(address: Address): Promise<TonAccountState> {
    const op: TonGatewayOperation = 'getAccountState';
    const head = await this.read(op, '/v2/blockchain/masterchain-head', MasterchainHeadSchema);
    const id = encodeURIComponent(address.toRawString());
    const account = await this.read(op, `/v2/blockchain/accounts/${id}`, RawAccountSchema);
    const after = await this.read(op, '/v2/blockchain/masterchain-head', MasterchainHeadSchema);
    if (after.seqno < head.seqno || after.gen_utime < head.gen_utime) throw malformed(op);
    if (!sameAddress(account.address, address)) throw malformed(op);
    const status = statusOf(account.status);
    if (status === null) throw malformed(op);
    let lastTx: TonAccountState['lastTx'] = null;
    if (account.last_transaction_lt > 0) {
      if (account.last_transaction_hash === undefined) throw malformed(op);
      lastTx = {
        lt: BigInt(account.last_transaction_lt),
        hash: account.last_transaction_hash.toLowerCase(),
      };
    }
    let data: Buffer | null = null;
    if (status === 'active') {
      if (account.data === undefined) throw malformed(op);
      data = Buffer.from(account.data, 'hex');
      try {
        Cell.fromBoc(data);
      } catch {
        throw malformed(op);
      }
    }
    return {
      status,
      balanceNano: BigInt(account.balance),
      data,
      // Stage 2 fix (SA M-2): the head's time is not the account state's; lagging back by
      // TONAPI_MAX_LAG_SEC keeps the EXPIRED proof on the safe side (it only waits longer).
      chainTime: Math.max(0, head.gen_utime - TONAPI_MAX_LAG_SEC),
      lastTx,
    };
  }

  async getTransactions(address: Address, page: TxPage): Promise<readonly Transaction[]> {
    const op: TonGatewayOperation = 'getTransactions';
    if (!Number.isSafeInteger(page.limit) || page.limit < 1 || page.limit > MAX_PAGE) {
      throw new TonGatewayError(op, 'REFUSED');
    }
    const query = new URLSearchParams({ limit: String(page.limit), sort_order: 'desc' });
    // `before_lt` is exclusive (lt < before_lt): lt + 1 starts the page AT the known transaction.
    if (page.at !== undefined) query.set('before_lt', (page.at.lt + 1n).toString());
    const id = encodeURIComponent(address.toRawString());
    const path = `/v2/blockchain/accounts/${id}/transactions?${query.toString()}`;
    const answer = await this.read(op, path, TransactionsSchema);
    if (answer.transactions.length > page.limit) throw malformed(op);
    const account = BigInt(`0x${address.hash.toString('hex')}`);
    const txs = answer.transactions.map((stated) => {
      const tx = parsedTransaction(stated.raw, op);
      if (tx.hash().toString('hex') !== stated.hash.toLowerCase()) throw malformed(op);
      if (tx.lt !== BigInt(stated.lt) || tx.address !== account) throw malformed(op);
      return tx;
    });
    for (let i = 1; i < txs.length; i += 1) {
      const newer = txs[i - 1];
      const older = txs[i];
      if (newer === undefined || older === undefined || older.lt >= newer.lt) throw malformed(op);
    }
    const first = txs[0];
    // A page that should start AT a known transaction and is empty contradicts the anchor.
    if (page.at !== undefined && first === undefined) throw malformed(op);
    if (
      page.at !== undefined &&
      first !== undefined &&
      (first.lt !== page.at.lt || first.hash().toString('hex') !== page.at.hash)
    ) {
      throw malformed(op);
    }
    return txs;
  }

  /** One GET, size-bounded, parsed with `schema`; every failure a coarse TonGatewayError. */
  private async read<T>(op: TonGatewayOperation, path: string, schema: z.ZodType<T>): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.options.witness.endpoint}${path}`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: this.options.witness.key.authorizationHeader(),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new TonGatewayError(op, isTimeout(error) ? 'TIMEOUT' : 'NETWORK');
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw new TonGatewayError(op, 'HTTP');
    }
    const text = await this.boundedText(op, response);
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      throw malformed(op);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw malformed(op);
    return parsed.data;
  }

  private async boundedText(op: TonGatewayOperation, response: Response): Promise<string> {
    const body = response.body;
    if (body === null) throw malformed(op);
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > this.maxBytes) {
          await reader.cancel();
          throw malformed(op);
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof TonGatewayError) throw error;
      throw new TonGatewayError(op, isTimeout(error) ? 'TIMEOUT' : 'NETWORK');
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}

function malformed(op: TonGatewayOperation): TonGatewayError {
  return new TonGatewayError(op, 'MALFORMED');
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

/** tonapi's status in the gateway's terms; `nonexist` (never our hot wallet) is unusable. */
function statusOf(
  status: z.infer<typeof RawAccountSchema>['status'],
): TonAccountState['status'] | null {
  switch (status) {
    case 'active':
      return 'active';
    case 'uninit':
      return 'uninitialized';
    case 'frozen':
      return 'frozen';
    case 'nonexist':
      return null;
  }
}

function sameAddress(text: string, address: Address): boolean {
  try {
    return Address.parse(text).equals(address);
  } catch {
    return false;
  }
}

function parsedTransaction(rawHex: string, op: TonGatewayOperation): Transaction {
  try {
    const cells = Cell.fromBoc(Buffer.from(rawHex, 'hex'));
    const [root, ...rest] = cells;
    if (root === undefined || rest.length > 0) throw malformed(op);
    return loadTransaction(root.beginParse());
  } catch {
    throw malformed(op);
  }
}
