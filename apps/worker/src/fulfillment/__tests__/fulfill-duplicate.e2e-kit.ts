import { randomBytes, randomUUID } from 'node:crypto';
import { beginCell, type Cell } from '@ton/core';
import { coreHoldNote } from '@repo/shared';
import type {
  AttemptJson,
  PrepareContext,
  PrepareResult,
} from '../../adapters/fulfillment-adapter';
import { SimulatedFragmentAdapter } from '../../adapters/simulator/simulated-fragment.adapter';
import * as duplicates from '../../ton/ton-duplicate-payload';
import { tonInstructionOf, type TonInstruction } from '../fulfill-steps';
import { STARS, attemptsOf, orderRow, transfersOf } from './fulfill-e2e.fixtures';
import type { FulfillE2e } from './fulfill-e2e.harness';

// The shared parts of the "one payment link is paid once" suites (S8 round 2 + delta CR):
// fulfill-duplicate-payload.e2e-spec.ts (the payload hash) and fulfill-duplicate-keys.e2e-spec.ts
// (the Fragment request id, the fail-closed hash, replays and races).

export const hex64 = (): string => randomBytes(32).toString('hex');

/** A late chain fact as the reconciler writes it (fulfill-late-payout.e2e-spec.ts, S9f). */
const SEQNO_HELD = {
  late: { from: 'EXPIRED', outcome: 'SEQNO_HELD', via: 'SCAN', txHash: hex64(), txLt: '7' },
};

/** How another order's earlier payout was left (`SENDING_ONLY`: alive, not signed yet). */
export type EarlierPayout =
  'EXPIRED_LATE' | 'EXPIRED' | 'ONCHAIN_FAILED' | 'ATTEMPT_ONLY' | 'SENDING_ONLY';

type JsonObject = { readonly [key: string]: AttemptJson };

/** Rewrites the simulator's prepared request (TON instruction included). */
type Rewrite = (request: JsonObject, ton: TonInstruction) => JsonObject;

/**
 * A payment payload in the recorded Stars comment form (owner 2026-12-08) for the e2e orders'
 * quantity, naming `ref` (Fragment's own reference, never the request id).
 */
function starsPayload(ref: string, gap = '\n\n'): Cell {
  return beginCell()
    .storeUint(0, 32)
    .storeStringTail(`${String(STARS)} Telegram Stars ${gap}Ref#${ref}`)
    .endCell();
}

/** The attempt's `fragment` as the adapter writes it: product, request id, count, Ref and its key. */
const fragmentOf = (reqId: string, ref: string) => ({
  product: 'STARS',
  reqId,
  quantity: STARS,
  ref,
  refKey: duplicates.fragmentRefKey(ref),
});

function isJsonObject(value: AttemptJson): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The simulator with its prepared request rewritten (a confused or replayed provider). */
class RewritingFragment extends SimulatedFragmentAdapter {
  rewrite: Rewrite = (request) => request;

  override async prepare(context: PrepareContext): Promise<PrepareResult> {
    const result = await super.prepare(context);
    if (result.status !== 'READY') return result;
    const request = result.prepared.request;
    const ton = tonInstructionOf(request);
    if (ton === null || !isJsonObject(request)) {
      throw new Error('the simulator gave no TON instruction');
    }
    const next = this.rewrite(request, ton);
    return { ...result, prepared: { ...result.prepared, request: next } };
  }
}

/**
 * The helpers of one suite. Each test (and each run on a reused test database) gets its own
 * payload and request id: the test database keeps the earlier tests' rows, and a key they carry
 * would hold this test's FIRST order already, before the step the test is about.
 */
export function useDuplicateKit(t: FulfillE2e) {
  let link: Cell = beginCell().endCell();
  let reqId = '';
  let ref = '';
  beforeEach(() => {
    reqId = `req-${randomUUID()}`;
    // One link = one request id and one Ref (owner 2026-12-08: the Ref is not the request id).
    ref = `ref-${randomUUID()}`;
    link = starsPayload(ref);
  });
  afterEach(() => jest.restoreAllMocks());

  const linkHash = (): string => link.hash().toString('hex');

  /**
   * Stage 2 fix (CR #9a), owner 2026-12-08: the payload does NOT name the Ref the attempt records
   * (a bug or a changed row the adapter's own check would have refused): the signing transaction
   * throws, nothing is stored or sent.
   */
  const bootRefMismatch = () =>
    bootWith((request, ton) => ({
      ...request,
      fragment: fragmentOf(reqId, ref),
      ton: {
        ...ton,
        payloadBoc: starsPayload(`ref-${randomUUID()}`).toBoc().toString('base64'),
      },
    }));

  async function bootWith(rewrite: Rewrite, payAddresses?: ReadonlySet<string>) {
    const fragment = new RewritingFragment(t.env, t.script);
    fragment.rewrite = rewrite;
    return t.boot({
      adapters: new Map([['FRAGMENT', fragment]]),
      ...(payAddresses === undefined ? {} : { payAddresses }),
    });
  }

  /**
   * D-89 SA L-3 (review CR): the simulator's link (its payload, count and Ref unchanged) paid to
   * `toAddress`, with `payAddresses` as FRAGMENT_PAY_ADDRESSES.
   */
  const bootPayee = (toAddress: string, payAddresses: ReadonlySet<string>) =>
    bootWith((request, ton) => ({ ...request, ton: { ...ton, toAddress } }), payAddresses);

  /** Every order gets the SAME payload (and so the same request id and Ref). */
  const bootOneLink = () =>
    bootWith((request, ton) => ({
      ...request,
      fragment: fragmentOf(reqId, ref),
      ton: { ...ton, payloadBoc: link.toBoc().toString('base64') },
    }));

  /**
   * Every order keeps its own payload (its own Ref) but gets the SAME Fragment request id (delta
   * CR #2). The payload is the recorded comment naming the attempt's Ref, as the signing-time
   * check needs (owner 2026-12-08).
   */
  const bootOneReqId = () =>
    bootWith((request, ton) => {
      const own = `ref-${randomUUID()}`;
      return {
        ...request,
        fragment: fragmentOf(reqId, own),
        ton: { ...ton, payloadBoc: starsPayload(own).toBoc().toString('base64') },
      };
    });

  /**
   * CR #2 / SA L-5: every order has its own request id and its own payload hash, but the SAME
   * Fragment Ref (with `caseVariant`, every second order writes it in upper case: SA L-2, one
   * normalized key). The hashes differ through the gap's length (the comment form allows 1-8
   * blanks), so only the Ref ties the orders.
   */
  const bootOneRef = (caseVariant: boolean) => {
    let n = 0;
    return bootWith((request, ton) => {
      n += 1;
      const own = caseVariant && n % 2 === 0 ? ref.toUpperCase() : ref;
      return {
        ...request,
        fragment: fragmentOf(`req-${randomUUID()}`, own),
        ton: {
          ...ton,
          payloadBoc: starsPayload(own, '\n'.repeat(1 + n))
            .toBoc()
            .toString('base64'),
        },
      };
    });
  };

  async function holdNote(orderId: string): Promise<string | null> {
    const event = await t.db.orderEvent.findFirst({
      where: { orderId, to: 'HELD' },
      select: { note: true },
    });
    return event?.note ?? null;
  }

  async function expectHeldNoTransfer(orderId: string): Promise<void> {
    expect(await orderRow(t.db, orderId)).toEqual(
      expect.objectContaining({ status: 'HELD', statusReason: 'ADAPTER_ERROR' }),
    );
    expect(await transfersOf(t.db, orderId)).toHaveLength(0);
  }

  /** The core's check (SENDING commit): a core hold whose note names the cause; no attempt. */
  async function expectCoreHold(orderId: string, why = 'DUPLICATE_PAYLOAD'): Promise<void> {
    await expectHeldNoTransfer(orderId);
    expect(await holdNote(orderId)).toBe(coreHoldNote('ADAPTER_ERROR', why));
    expect(await attemptsOf(t.db, orderId)).toHaveLength(0);
  }

  /**
   * Another order's earlier payout of THIS test's payload (or, with `byReqId`, of its request id
   * only), as the TON module and the reconciler leave it: attempt FAILED (or still SENDING) with
   * the key on its request; its transfer EXPIRED (with or without a late fact on the attempt) or
   * ONCHAIN_FAILED, or no transfer at all. Made with the guards off (tests only).
   */
  async function earlierPayoutOf(
    orderId: string,
    kind: EarlierPayout,
    byReqId = false,
  ): Promise<void> {
    const late = kind === 'EXPIRED_LATE';
    const payloadHash = byReqId ? hex64() : linkHash();
    const request = byReqId
      ? { fragment: { product: 'STARS', reqId }, [duplicates.TON_PAYLOAD_HASH_KEY]: payloadHash }
      : { [duplicates.TON_PAYLOAD_HASH_KEY]: payloadHash };
    await t.db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
      const attempt = await tx.fulfillmentAttempt.create({
        data: {
          orderId,
          attemptNo: 1,
          adapter: 'FRAGMENT',
          status: kind === 'SENDING_ONLY' ? 'SENDING' : 'FAILED',
          request,
          ...(late ? { response: { ton: SEQNO_HELD } } : {}),
        },
        select: { id: true },
      });
      if (kind === 'ATTEMPT_ONLY' || kind === 'SENDING_ONLY') return;
      await tx.tonTransfer.create({
        data: {
          purpose: 'ORDER',
          attemptId: attempt.id,
          network: 'testnet',
          walletAddress: `0:${hex64()}`,
          seqno: 1,
          validUntil: new Date(Date.now() - 3_600_000),
          toAddress: `0:${hex64()}`,
          amountNanoTon: 1_000_000n,
          payloadHash,
          extMsgHash: hex64(),
          bocBase64: 'te6cckE=',
          // A chain-seen ONCHAIN_FAILED carries its transaction (TonTransfer_chain_tx/lt checks).
          ...(kind === 'ONCHAIN_FAILED'
            ? { status: 'ONCHAIN_FAILED' as const, txHash: hex64(), txLt: 7n }
            : { status: 'EXPIRED' as const }),
        },
      });
    });
  }

  return {
    linkHash,
    bootOneLink,
    bootOneReqId,
    bootOneRef,
    bootRefMismatch,
    bootPayee,
    holdNote,
    expectHeldNoTransfer,
    expectCoreHold,
    earlierPayoutOf,
  };
}
