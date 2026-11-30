import { Logger } from '@nestjs/common';
import {
  fragmentProductKind,
  normalizeTgUsername,
  type AdapterHealth,
  type CostCurrency,
  type RecipientCheckResult,
} from '@repo/shared';
import { FRAGMENT_ADAPTER } from '../../pricing-sync/cost-sources/cost-source';
import {
  ADAPTER_CALL_TIMEOUT_MS,
  hasProviderRef,
  type AdapterBalance,
  type ConfirmResult,
  type FulfillmentAdapter,
  type PrepareContext,
  type PrepareResult,
  type ProductRef,
  type SendResult,
} from '../fulfillment-adapter';
import type { FragmentParser, SearchAnswer } from './fragment-answers';
import {
  FragmentShapeError,
  FragmentUnavailableError,
  type FragmentApi,
} from './fragment-api-client';
import { FRAGMENT_PRODUCT_SPECS, fragmentUnits, searchForm } from './fragment-forms';
import { ShapeLatch, type LatchCause } from './fragment-latch';
import { checkFound, preparePayout, type CheckOutcome, type PayoutDeps } from './fragment-payout';

// The REAL Fragment adapter (phase 5 S8, docs/06 "Oqim"): Telegram Stars and Premium bought on
// fragment.com and paid from our TON hot wallet. Like the simulator, it is TON-paid: `prepare`
// answers with a TON instruction (payee, amount, payload, the link's deadline) and the fulfillment
// core hands it to the TON module (fulfill-ton.runner.ts -> TonSenderService.pay), which signs
// under the wallet lock, stores the external message hash BEFORE broadcasting and confirms on the
// chain. Nothing here signs, sends or holds a key; `send`/`confirm` are not used for a TON-paid
// adapter and answer UNKNOWN, so a misuse ends in NEEDS_REVIEW, never in a delivery.
//
// Fail-closed everywhere (docs/06 "4", plan S8):
// - a product it cannot name (fragmentProductKind(slug) === null) is never priced or paid: the
//   check answers UNAVAILABLE, prepare REFUSED (HELD). No "unknown slug = Stars" (D-68 (3), (9));
// - Premium only for 3/6/12 months (REFUSED otherwise);
// - health is OK only while the parse layer is verified (fixtures), the latch is open
//   (fragment-latch.ts: an unknown answer on the payment path, a foreign payee, or repeated
//   unknown lookup answers close it for this process) and the session is READY (S7 N9);
// - "not now" failures are FragmentUnavailableError (AdapterTransientError: the last try holds
//   with NO_ADAPTER); everything else that stops a payment is a refusal with a fixed code.
// Logs carry the order id, the method and fixed codes: never a username, a name, the recipient
// handle, the hash, a cookie, the payee or the payload.

/** The longest a whole `prepare` (search, init, link, maybe a page for a new hash) may take. */
export const FRAGMENT_PREPARE_TIMEOUT_MS = 30_000;

export interface FragmentAdapterDeps {
  readonly client: FragmentApi;
  readonly parser: FragmentParser;
  /** The session's fail-closed health (FragmentHealth.liveAdapterHealth). */
  readonly sessionHealth: () => Promise<AdapterHealth>;
  /** FRAGMENT_PAY_ADDRESSES, raw (tonPayAddressesOf): the payee is checked here first (Q7). */
  readonly payAddresses: ReadonlySet<string>;
  /** linkMinValiditySec(TON_SEND_VALID_SEC) in ms (ton-tokens.ts). */
  readonly linkMinValidityMs: number;
  readonly now?: () => number;
  /** Told once when the latch closes: the owner's `fragmentAdapterDown` (FragmentAlerts). */
  readonly onLatch?: (cause: LatchCause) => void;
}

/** The normalized `username` field (own key only), or null. */
function usernameOf(fields: Readonly<Record<string, string>>): string | null {
  const raw = Object.hasOwn(fields, 'username') ? fields['username'] : undefined;
  return raw === undefined ? null : normalizeTgUsername(raw);
}

const UNAVAILABLE: RecipientCheckResult = Object.freeze({ status: 'UNAVAILABLE' });

export class FragmentAdapter implements FulfillmentAdapter {
  readonly code = FRAGMENT_ADAPTER;
  readonly costCurrency = 'TON';
  private readonly logger = new Logger(FragmentAdapter.name);
  private readonly latch: ShapeLatch;
  private readonly now: () => number;

  constructor(private readonly deps: FragmentAdapterDeps) {
    this.now = deps.now ?? Date.now;
    this.latch = new ShapeLatch(this.now, (cause) => {
      this.logger.error(
        `fragment adapter DOWN (${cause}): unsent Stars/Premium orders are held; ` +
          'fix the parse layer or the allowlist and restart',
      );
      this.deps.onLatch?.(cause);
    });
  }

  /** False when the parse layer is unverified or the latch closed: nothing is asked. */
  private usable(): boolean {
    return this.deps.parser.verified && !this.latch.closed;
  }

  async validateRecipient(
    product: ProductRef,
    input: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<RecipientCheckResult> {
    const kind = fragmentProductKind(product.slug);
    if (kind === null || !this.usable()) return UNAVAILABLE;
    // The lookup normalized the input against the product's form; a value that is not a username
    // here is NOT_FOUND (no Telegram account can have it), a missing field UNAVAILABLE. Neither
    // costs a token.
    if (!Object.hasOwn(input, 'username')) return UNAVAILABLE;
    const username = usernameOf(input);
    if (username === null) return { status: 'NOT_FOUND' };
    const spec = FRAGMENT_PRODUCT_SPECS[kind];
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(ADAPTER_CALL_TIMEOUT_MS)]);
    let found: CheckOutcome;
    try {
      const answer = await this.deps.client.call(
        spec,
        spec.search,
        searchForm(kind, username, null),
        'LOOKUP',
        deadline,
        (raw): SearchAnswer => this.deps.parser.search(kind, raw),
        (a) => a.kind === 'FAILED' && a.failure === 'STALE_HASH',
      );
      found = checkFound(kind, answer);
    } catch (error) {
      if (error instanceof FragmentShapeError) {
        found = { kind: 'SHAPE' };
      } else {
        if (!(error instanceof FragmentUnavailableError)) {
          this.logger.warn(`fragment check failed: ${error instanceof Error ? error.name : '?'}`);
        }
        return UNAVAILABLE;
      }
    }
    if (found.kind === 'SHAPE') this.lookupShape();
    return found.kind === 'RESULT' ? found.result : UNAVAILABLE;
  }

  /** CR #3 / SA M-3: one odd lookup fails only itself; repeated ones close the latch. */
  private lookupShape(): void {
    if (this.latch.lookupShape()) return;
    this.logger.warn(
      `fragment check: an answer of a shape we do not know ` +
        `(${String(this.latch.lookupShapesInWindow())} in the window)`,
    );
  }

  /** Price sync uses a cost source (fragment-cost.source.ts, phase 2 of S8), not this call. */
  quote(): Promise<{ readonly currency: CostCurrency; readonly costMinor: bigint }> {
    return Promise.reject(new Error('the Fragment price comes from its cost source'));
  }

  async prepare(context: PrepareContext): Promise<PrepareResult> {
    const kind = fragmentProductKind(context.product.slug);
    if (kind === null) {
      return { status: 'REFUSED', reason: 'not a Fragment product', code: 'PRODUCT' };
    }
    const units = fragmentUnits(kind, context.sku);
    if (units === null) {
      return { status: 'REFUSED', reason: 'not a quantity Fragment sells', code: 'UNITS' };
    }
    // Never paid unchecked (S2 audit L4): no handle, or no username to search again.
    if (!hasProviderRef(context.recipient)) return { status: 'RECIPIENT_GONE' };
    const username = usernameOf(context.recipient.fields);
    if (username === null) return { status: 'RECIPIENT_GONE' };
    // Health already said DOWN (the router does not pick it); a second line before any call.
    if (!this.usable()) throw new FragmentUnavailableError('ADAPTER_DOWN');
    const deps: PayoutDeps = {
      client: this.deps.client,
      parser: this.deps.parser,
      payAddresses: this.deps.payAddresses,
      nowMs: this.now,
      linkMinValidityMs: this.deps.linkMinValidityMs,
    };
    const outcome = await preparePayout(deps, {
      orderId: context.orderId,
      spec: FRAGMENT_PRODUCT_SPECS[kind],
      units,
      username,
      storedRef: context.recipient.providerRef,
      signal: AbortSignal.timeout(FRAGMENT_PREPARE_TIMEOUT_MS),
    });
    if (outcome.kind === 'SHAPE') {
      this.logger.error(`order ${context.orderId}: an answer of ${outcome.method} is unknown`);
      this.latch.close('SHAPE');
      // Nothing was sent: the job retries (and holds on its last try) or another order waits.
      throw new FragmentUnavailableError('ADAPTER_DOWN');
    }
    const result = outcome.result;
    if (result.status === 'REFUSED') {
      this.logger.warn(`order ${context.orderId}: fragment refused (${result.code ?? '?'})`);
      // SA L-3: a payee outside the allowlist is the strongest sign something changed.
      if (result.code === 'PAYEE') this.latch.close('PAYEE');
    }
    return result;
  }

  send(): Promise<SendResult> {
    return Promise.resolve({ status: 'UNKNOWN', detail: 'a TON-paid adapter is not sent here' });
  }

  confirm(): Promise<ConfirmResult> {
    return Promise.resolve({
      status: 'UNKNOWN',
      detail: 'a TON-paid adapter is confirmed on chain',
    });
  }

  /** The hot wallet's balance is the TON module's (ton-balance.monitor.ts), never guessed here. */
  getBalance(): Promise<AdapterBalance> {
    return Promise.reject(new Error('the TON balance is read by the TON module'));
  }

  async health(): Promise<AdapterHealth> {
    if (!this.usable()) return 'DOWN';
    return this.deps.sessionHealth();
  }
}
