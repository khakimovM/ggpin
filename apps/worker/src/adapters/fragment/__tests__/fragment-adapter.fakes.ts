import type { AdapterHealth, FragmentProductKind } from '@repo/shared';
import { beginCell } from '@ton/core';
import { SIMULATED_FRAGMENT_PAY_ADDRESS } from '../../simulator/simulator-script';
import type { PrepareContext } from '../../fulfillment-adapter';
import type {
  FragmentParser,
  InitAnswer,
  LinkAnswer,
  RawAnswer,
  SearchAnswer,
} from '../fragment-answers';
import { FragmentShapeError, type FragmentApi } from '../fragment-api-client';
import type { FragmentAdapterMethod, FragmentProductSpec } from '../fragment-forms';
import type { FragmentLane } from '../fragment-rate-limit';
import type { LatchCause } from '../fragment-latch';
import { FragmentAdapter } from '../fragment.adapter';
import { linkMinValiditySec } from '../../../ton/ton-tokens';

// SYNTHETIC doubles for the real Fragment adapter's unit tests (phase 5 S8, phase 1). They stand
// for the parse layer's OUTPUT (ggpin's normalized answers), never for Fragment's JSON: nothing
// here is a recorded or guessed Fragment shape. The payee is the simulator's keyless placeholder.

export const PAYEE = SIMULATED_FRAGMENT_PAY_ADDRESS;
/** The scripted init's request id (the link's confirm id). */
export const REQ_ID = 'req_synthetic_1';
/** Fragment's own payment reference in the scripted comment: NOT the req_id, as recorded. */
export const FRAGMENT_REF = 'SynthRef01';
/** An op-0 comment of `text`. */
export function commentBoc(text: string): string {
  return beginCell().storeUint(0, 32).storeStringTail(text).endCell().toBoc().toString('base64');
}
/** The recorded Stars comment form (2026-12-07) for `quantity` with Fragment's Ref. */
export function starsComment(quantity: number, ref = FRAGMENT_REF): string {
  return `${String(quantity)} Telegram Stars \n\nRef#${ref}`;
}
/** The default scripted payload: the comment of the default order (50 Stars). */
export const PAYLOAD_BOC = commentBoc(starsComment(50));
/** Our synthetic hot wallet (raw), the one every scripted link is made out for. */
export const HOT_WALLET = `0:${'ab'.repeat(32)}`;
export const STORED_REF = 'synthetic-recipient-1';
/** The adapters' clock (ms) and a link deadline 600 s after it. */
export const NOW_MS = 1_900_000_000_000;
export const LINK_VALID_UNTIL = NOW_MS / 1_000 + 600;
/** linkMinValiditySec(60) in ms: what prepare asks of a fresh link here (120 s). */
export const LINK_MIN_VALIDITY_MS = linkMinValiditySec(60) * 1_000;

export interface Call {
  readonly method: FragmentAdapterMethod;
  readonly fields: Readonly<Record<string, string>>;
  readonly lane: FragmentLane;
  readonly page: string;
  readonly signal: AbortSignal;
}

/**
 * The client: records every call and lets the scripted parser answer (or throws `fail`). Like the
 * real one (CR #11): an aborted signal rejects, a parse throw is a FragmentShapeError of the method,
 * and an answer the stale predicate matches is asked once more (a fresh hash, `refreshes`).
 */
export class FakeApi implements FragmentApi {
  readonly calls: Call[] = [];
  fail: Error | null = null;
  refreshes = 0;

  call<A>(
    spec: FragmentProductSpec,
    method: FragmentAdapterMethod,
    fields: Readonly<Record<string, string>>,
    lane: FragmentLane,
    signal: AbortSignal,
    parse: (raw: RawAnswer) => A,
    isStaleHash?: (answer: A) => boolean,
  ): Promise<A> {
    this.calls.push({ method, fields, lane, page: spec.pagePath, signal });
    if (this.fail !== null) return Promise.reject(this.fail);
    if (signal.aborted) return Promise.reject(new Error('aborted'));
    try {
      const first = parse({ status: 200, body: '' });
      if (isStaleHash === undefined || !isStaleHash(first)) return Promise.resolve(first);
      this.refreshes += 1;
      return Promise.resolve(parse({ status: 200, body: '' }));
    } catch {
      return Promise.reject(new FragmentShapeError(method));
    }
  }

  methods(): FragmentAdapterMethod[] {
    return this.calls.map((c) => c.method);
  }
}

const OK_MESSAGE = { address: PAYEE, amountNano: 250_000_000n, payloadBoc: PAYLOAD_BOC };

/** A verified parse layer whose answers the test sets. */
export class ScriptedParser implements FragmentParser {
  verified = true;
  /** Products this parse layer is verified for (stage 2: the real one has Stars only). */
  readonly verifiedKinds = new Set<FragmentProductKind>(['STARS', 'PREMIUM']);
  /** Answers given before the fixed ones below, first one first (a stale hash, then fine). */
  readonly queue: (SearchAnswer | InitAnswer | LinkAnswer)[] = [];
  searchAnswer: SearchAnswer = {
    kind: 'FOUND',
    recipient: STORED_REF,
    displayName: 'Synthetic Name',
    notices: [],
  };
  initAnswer: InitAnswer = { kind: 'OK', reqId: REQ_ID, amountNano: 250_000_000n };
  linkAnswer: LinkAnswer = {
    kind: 'OK',
    validUntilSec: LINK_VALID_UNTIL,
    messages: [OK_MESSAGE],
    from: HOT_WALLET,
    confirmId: REQ_ID,
  };
  readonly kinds: FragmentProductKind[] = [];

  verifiedFor(kind: FragmentProductKind): boolean {
    return this.verifiedKinds.has(kind);
  }

  search(kind: FragmentProductKind): SearchAnswer {
    this.kinds.push(kind);
    return (this.queue.shift() as SearchAnswer | undefined) ?? this.searchAnswer;
  }

  init(): InitAnswer {
    return (this.queue.shift() as InitAnswer | undefined) ?? this.initAnswer;
  }

  link(): LinkAnswer {
    return (this.queue.shift() as LinkAnswer | undefined) ?? this.linkAnswer;
  }

  sameRecipient(stored: string, fresh: string): boolean {
    return stored === fresh;
  }
}

export interface Built {
  readonly adapter: FragmentAdapter;
  readonly api: FakeApi;
  readonly parser: ScriptedParser;
  /** Every latch close the adapter reported (the owner's fragmentAdapterDown). */
  readonly latches: LatchCause[];
  sessionHealth: AdapterHealth;
  /** The adapter's clock; tests move it. */
  nowMs: number;
}

export function buildAdapter(nowMs = NOW_MS): Built {
  const api = new FakeApi();
  const parser = new ScriptedParser();
  const latches: LatchCause[] = [];
  const built: Built = {
    api,
    parser,
    latches,
    nowMs,
    sessionHealth: 'OK',
    adapter: new FragmentAdapter({
      client: api,
      parser,
      sessionHealth: () => Promise.resolve(built.sessionHealth),
      payAddresses: new Set([PAYEE]),
      linkMinValidityMs: LINK_MIN_VALIDITY_MS,
      hotWalletRaw: HOT_WALLET,
      now: () => built.nowMs,
      onLatch: (cause) => latches.push(cause),
    }),
  };
  return built;
}

export const STARS = { id: 'cmprodstars00000000000001', slug: 'telegram-stars' };
export const PREMIUM = { id: 'cmprodprem000000000000001', slug: 'telegram-premium' };

export function prepareContext(overrides: Partial<PrepareContext> = {}): PrepareContext {
  return {
    orderId: 'cmorder000000000000000001',
    userId: 'cmuser0000000000000000001',
    attemptNo: 1,
    product: STARS,
    sku: { id: null, quantity: 50 },
    recipient: { fields: { username: 'synthetic_user' }, providerRef: STORED_REF },
    ...overrides,
  };
}

export function premiumContext(months: number, skuId: string | null = 'cmsku0000000000000000001') {
  return prepareContext({ product: PREMIUM, sku: { id: skuId, quantity: months } });
}

export const NO_SIGNAL = new AbortController().signal;
