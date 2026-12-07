import { z } from 'zod';

// The tonapi answers the D-60 (2) witness reads, from tonapi's own OpenAPI spec (opentonapi
// api/openapi.yml, OpenAPI 3.0.0, "REST api to TON blockchain explorer" v2.0.0, read 2026-12-02;
// docs.tonconsole.com/tonapi for the `Authorization: Bearer` header). Only the fields the witness
// reads are checked; tonapi adds fields freely, so the objects are not strict. NOT YET SEEN LIVE:
// the first live start confirms these shapes against real answers (docs/06).
//
// - GET /v2/blockchain/masterchain-head -> BlockchainBlock: `gen_utime` int64, `seqno` int32.
// - GET /v2/blockchain/accounts/{account_id} -> BlockchainRawAccount: required address, balance
//   (int64), status (AccountStatus: nonexist | uninit | active | frozen), last_transaction_lt
//   (int64), storage; optional data (format cell), last_transaction_hash (string).
// - GET /v2/blockchain/accounts/{account_id}/transactions?before_lt&limit&sort_order -> Transactions
//   `{transactions: Transaction[]}`; Transaction: hash (string), lt (int64), raw ("hex encoded boc
//   with raw transaction").

/** A JSON integer that is exact in JavaScript (an int64 past 2^53 - 1 is refused, never rounded). */
const safeInt = z.number().int().nonnegative().refine(Number.isSafeInteger, 'not a safe integer');
const hex64 = z.string().regex(/^[0-9a-fA-F]{64}$/);
const hexBoc = z.string().regex(/^(?:[0-9a-fA-F]{2})+$/);

export const MasterchainHeadSchema = z.object({
  seqno: safeInt,
  gen_utime: safeInt,
});

export const RawAccountSchema = z.object({
  address: z.string().min(1).max(128),
  balance: safeInt,
  status: z.enum(['nonexist', 'uninit', 'active', 'frozen']),
  last_transaction_lt: safeInt,
  last_transaction_hash: hex64.optional(),
  data: hexBoc.optional(),
});

export const TransactionsSchema = z.object({
  transactions: z.array(
    z.object({
      hash: hex64,
      lt: safeInt,
      raw: hexBoc,
    }),
  ),
});

export type MasterchainHead = z.infer<typeof MasterchainHeadSchema>;
export type RawAccount = z.infer<typeof RawAccountSchema>;
