import type { Address } from '@ton/core';
import type { TonNetwork } from './ton-mnemonic';
import { recordLeaks, recordSanitizer, type RecordRole } from './ton-record-sanitize';
import type { TonChainRecord, TonChainRecorder } from './ton-recording.gateway';
import type { SelftestReport } from './ton-selftest-flow';
import { SELFTEST_BOUNCE_SUBWALLET } from './ton-selftest-record-steps';
import { SELFTEST_SUBWALLET } from './ton-selftest-sign';
import { walletContractFor, type TonWallet } from './ton-wallet';
import type { ToncenterExchange, ToncenterRecorder } from './toncenter-record';

// What `ton:selftest --record` stages for the owner (S12, plan Q-15, docs/06 L-1): three JSON
// files, each sanitized and then leak-checked as the exact text that would be written.
//   http.json    every toncenter exchange: method, params, status, body (the "not found" answers)
//   chain.json   what the gateway returned, as facts (fees, `now`, `aborted`, bounce, phases)
//   summary.json the steps, their outcome, and which numbers these recordings are to settle
// A file that fails the leak check is withheld (its rule names are reported, never a value).
// Only a testnet recording exists: the recorder refuses to be made for any other network.

/** Bumped when a file's shape changes (the lead reads them by hand). */
export const TON_RECORD_FORMAT = 2;

/**
 * What the recordings are for. The owner's run of 2026-12-10 settled the bounce ceiling, the
 * destination grace and the fake chain's fees and bounce (docs/06 S12 "Yozuv natijasi"); the
 * not-found shape and `unknownCursor` still wait for a recording that shows them.
 */
export const TON_RECORD_SETTLES: readonly string[] = [
  'TON_BOUNCE_FEE_MAX_NANO (shared review-proof.ts): the BOUNCE step in chain.json',
  'destGraceSec (worker ton-tokens.ts DEFAULT_DEST_GRACE_SEC): findResultTx timing',
  'isToncenterNotFound (worker toncenter.gateway.ts): the real not-found answers of B and C',
  'fake chain shapes (fake-ton-chain.ts fees, fake-ton-state.ts bounce, unknownCursor)',
];

export class TonRecordRefusedError extends Error {
  constructor(reason: string) {
    super(`ton self-test recording refused: ${reason}`);
    this.name = 'TonRecordRefusedError';
  }
}

export type RecordFile =
  | { readonly file: string; readonly text: string }
  | { readonly file: string; readonly withheld: readonly string[] };

interface Timed {
  readonly atMs: number;
}

export class TonSelftestRecorder implements ToncenterRecorder, TonChainRecorder {
  readonly #http: Array<Timed & ToncenterExchange> = [];
  readonly #chain: Array<Timed & TonChainRecord> = [];
  readonly #startedAt: number;

  constructor(
    network: TonNetwork,
    private readonly clock: () => number = Date.now,
  ) {
    if (network !== 'testnet') throw new TonRecordRefusedError('testnet only');
    this.#startedAt = clock();
  }

  exchange(entry: ToncenterExchange): void {
    this.#http.push({ atMs: this.clock() - this.#startedAt, ...entry });
  }

  chain(entry: TonChainRecord): void {
    this.#chain.push({ atMs: this.clock() - this.#startedAt, ...entry });
  }

  /**
   * The files to stage. `roles`: our own accounts and key (selftestRoles), replaced by their role
   * label and never allowed in full. `report` is null when the run stopped before it ended.
   */
  files(report: SelftestReport | null, at: Date, roles: readonly RecordRole[]): RecordFile[] {
    const s = recordSanitizer(roles);
    const http = this.#http.map((e) => ({
      atMs: e.atMs,
      method: e.method,
      fresh: e.fresh,
      params: s.json(e.params),
      status: e.status,
      error: e.error,
      body: e.body === null ? null : s.body(e.body),
    }));
    const chain = this.#chain.map((e) => s.json(e));
    const summary = s.json({
      tool: 'ton-selftest',
      format: TON_RECORD_FORMAT,
      network: 'testnet',
      recordedAt: at.toISOString(),
      finished: report !== null,
      ok: report?.ok ?? false,
      steps: report?.steps ?? [],
      counts: { http: http.length, chain: chain.length },
      settles: TON_RECORD_SETTLES,
    });
    const known = roles.flatMap((role) => role.values);
    return [
      checked('summary.json', summary, known),
      checked('http.json', http, known),
      checked('chain.json', chain, known),
    ];
  }
}

/** Every form an address is written in: raw, bare hash hex, and the eight friendly forms. */
function addressForms(address: Address): string[] {
  const forms = [address.toRawString(), address.hash.toString('hex')];
  for (const urlSafe of [true, false]) {
    for (const bounceable of [true, false]) {
      for (const testOnly of [true, false]) {
        forms.push(address.toString({ urlSafe, bounceable, testOnly }));
      }
    }
  }
  return forms;
}

/**
 * Our own accounts and key by role (SA L-2): the hot wallet, the two subwallets the steps pay,
 * and the public key (hex and base64). In a staged file each appears only as its label. The secret
 * key and the mnemonic never reach the recorder at all (the wallet object keeps them).
 */
export function selftestRoles(
  wallet: Pick<TonWallet, 'address' | 'own' | 'network'>,
): RecordRole[] {
  const subwallet = (n: number): Address =>
    walletContractFor(wallet.own.publicKey, wallet.network, n).address;
  return [
    { label: 'our-wallet', values: addressForms(wallet.address) },
    { label: 'subwallet-1', values: addressForms(subwallet(SELFTEST_SUBWALLET)) },
    { label: 'subwallet-2', values: addressForms(subwallet(SELFTEST_BOUNCE_SUBWALLET)) },
    {
      label: 'our-public-key',
      values: [wallet.own.publicKey.toString('hex'), wallet.own.publicKey.toString('base64')],
    },
  ];
}

/** Every value of the roles: what must not appear in full anywhere (tests, the leak check). */
export function selftestKnownValues(
  wallet: Pick<TonWallet, 'address' | 'own' | 'network'>,
): string[] {
  return selftestRoles(wallet).flatMap((role) => role.values);
}

function checked(file: string, value: unknown, known: readonly string[]): RecordFile {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const leaks = recordLeaks(text, known);
  return leaks.length === 0 ? { file, text } : { file, withheld: leaks };
}
