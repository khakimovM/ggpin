import { fragmentReqIdOf } from '../../ton/ton-duplicate-payload';
import { ADAPTER_CALL_TIMEOUT_MS } from '../fulfillment-adapter';
import type { RawAnswer } from './fragment-answers';
import type { FragmentApi } from './fragment-api-client';
import { FRAGMENT_CONFIRM_METHOD, FRAGMENT_PRODUCT_SPECS } from './fragment-forms';

// Telling Fragment we paid (owner 2026-12-02, Q-3 variant B). The link answer names a
// `confirm_method: "confirmReq"` with `confirm_params: {id: <req_id>}` that fragment.com's own page
// calls after the wallet sent the transfer. We call it AFTER the order is DELIVERED on chain (the
// N1-B atomic write is unchanged): it never changes an order, never resends, never refunds. A few
// tries; when none is accepted the owner hears (the alert key is the owner's to approve) and looks
// at Fragment by hand.
//
// NOT RECORDED: neither the exact request of confirmReq (only `id` is sent: the recorded
// `confirm_params`) nor its answer. The answer is read TOLERANTLY: a 200 JSON object without
// `error` and without `ok: false` counts as accepted; keys we have not seen are only COUNTED (for
// the log), never a latch. The first real payment must record it (docs/06).

/** Tries of confirmReq, with the pause before each try after the first. */
export const CONFIRM_RETRY_DELAYS_MS: readonly number[] = [0, 2_000, 5_000];

export type ConfirmAnswer =
  { readonly kind: 'ACCEPTED'; readonly unknownKeys: number } | { readonly kind: 'REFUSED' };

/** The tolerant reading of a confirmReq answer (never throws). */
export function readConfirmAnswer(raw: RawAnswer): ConfirmAnswer {
  if (raw.status !== 200) return { kind: 'REFUSED' };
  let json: unknown;
  try {
    json = JSON.parse(raw.body) as unknown;
  } catch {
    return { kind: 'REFUSED' };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return { kind: 'REFUSED' };
  if (Object.hasOwn(json, 'error')) return { kind: 'REFUSED' };
  const ok: unknown = Reflect.get(json, 'ok');
  if (ok === false) return { kind: 'REFUSED' };
  const unknownKeys = Object.keys(json).filter((key) => key !== 'ok').length;
  return { kind: 'ACCEPTED', unknownKeys };
}

export type ConfirmOutcome =
  /** Fragment accepted it (`unknownKeys`: keys of its answer we have not recorded). */
  | { readonly kind: 'CONFIRMED'; readonly unknownKeys: number }
  /** Every try failed: the owner is told; the order stays DELIVERED. */
  | { readonly kind: 'FAILED' }
  /** Not a Fragment payout we can name (no req_id / product on the attempt): nothing to call. */
  | { readonly kind: 'SKIPPED' };

export interface ConfirmDeps {
  readonly client: FragmentApi;
  readonly sleep: (ms: number) => Promise<void>;
}

/** The Fragment product the attempt's request names, or null. */
function productOf(request: unknown): 'STARS' | 'PREMIUM' | null {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) return null;
  const fragment: unknown = Reflect.get(request, 'fragment');
  if (typeof fragment !== 'object' || fragment === null || Array.isArray(fragment)) return null;
  const product: unknown = Reflect.get(fragment, 'product');
  return product === 'STARS' || product === 'PREMIUM' ? product : null;
}

/** confirmReq with a few tries. Never throws: a failure is FAILED. */
export async function confirmPaid(deps: ConfirmDeps, request: unknown): Promise<ConfirmOutcome> {
  const reqId = fragmentReqIdOf(request);
  const product = productOf(request);
  if (reqId === null || product === null) return { kind: 'SKIPPED' };
  const spec = FRAGMENT_PRODUCT_SPECS[product];
  for (const delay of CONFIRM_RETRY_DELAYS_MS) {
    if (delay > 0) await deps.sleep(delay);
    try {
      const answer = await deps.client.call(
        spec,
        FRAGMENT_CONFIRM_METHOD,
        { id: reqId },
        'PAYMENT',
        AbortSignal.timeout(ADAPTER_CALL_TIMEOUT_MS),
        readConfirmAnswer,
        () => false,
      );
      if (answer.kind === 'ACCEPTED') return { kind: 'CONFIRMED', unknownKeys: answer.unknownKeys };
    } catch {
      // Unavailable (session, rate limit, network): the next try, or FAILED.
    }
  }
  return { kind: 'FAILED' };
}
