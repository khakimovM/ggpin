import { Injectable } from '@nestjs/common';
import {
  ProductInputSchema,
  normalizeRecipientInput,
  recipientWarningsOf,
  type ProductInput,
  type RecipientCheckResult,
  type RecipientRefusalReason,
  type ValidateRecipientBody,
  type ValidateRecipientResponse,
} from '@repo/shared';
import { AppError } from '../../common/exceptions/app-error';
import { FixedWindowCounter } from '../../infra/redis/fixed-window-counter';
import { RecipientCheckClient } from './recipient-check.client';
import { RecipientCheckGate } from './recipient-check.gate';
import { RecipientTokenStore } from './recipient-token.store';
import { RecipientsRepository, type RecipientProduct } from './recipients.repository';

/** Checks per user per window (docs/04 Q-E: 20 a minute). Each one may cost a provider lookup. */
export const RECIPIENT_CHECK_LIMIT = { max: 20, windowSec: 60 } as const;

/**
 * Checks of game players per user, inside the limit above (D-108). Lower, because every one is a request
 * to a game supplier whose whole budget for our customers is about 22 a minute: one person trying
 * ids must not leave the others without a check.
 */
export const GAME_RECIPIENT_CHECK_LIMIT = { max: 6, windowSec: 60 } as const;

/**
 * And in an hour: the other limit alone lets four accounts keep the whole budget busy all day. Enough for
 * a person who looks up friends, far too little for one who walks through ids.
 */
export const GAME_RECIPIENT_HOURLY_LIMIT = { max: 40, windowSec: 3_600 } as const;

export const recipientCheckLimitKey = (userId: string): string => `rl:rcpt:${userId}`;
export const gameRecipientCheckLimitKey = (userId: string): string => `rl:rcpt:game:${userId}`;
export const gameRecipientHourlyLimitKey = (userId: string): string => `rl:rcpt:game-h:${userId}`;

/**
 * `POST /recipients/validate` (docs/04): turns "this product, this input" into the name the user
 * confirms and a recipient token bound to (user, product) for 10 minutes. Domain invariant 8:
 * the token is the only link between the name the user saw and the quote and order that follow,
 * so it is issued ONLY for a recipient the provider found, carrying the provider's handle that
 * fulfillment re-checks before paying (Q21). A recipient who exists but cannot receive the
 * product (REFUSED, e.g. already has Premium) is a blocking 422 with no token; the provider's
 * non-blocking notices (FOUND.notices) become `warnings[]` (phase 6, owner Q1/Q3).
 *
 * Order: limit, product, input, a game's own limit (a typing mistake the form catches costs none of
 * it), one-at-a-time slot, provider lookup, token. Nothing is written
 * before the lookup answers FOUND (an allow-list: any other answer, including one added to the
 * job contract later, issues no token). The input and the name never reach a log line (the client logs fixed text).
 *
 * Redis outage: the limiter, the slot and the token store throw (500, fail closed); the lookup itself
 * answers 503 RECIPIENT_CHECK_UNAVAILABLE.
 */
@Injectable()
export class RecipientsService {
  constructor(
    private readonly repository: RecipientsRepository,
    private readonly checks: RecipientCheckClient,
    private readonly tokens: RecipientTokenStore,
    private readonly counter: FixedWindowCounter,
    private readonly gate: RecipientCheckGate,
  ) {}

  async validate(userId: string, body: ValidateRecipientBody): Promise<ValidateRecipientResponse> {
    await this.enforceLimit(recipientCheckLimitKey(userId), RECIPIENT_CHECK_LIMIT);

    const product = await this.repository.findProduct(body.productId);
    if (product === null) throw new AppError('NOT_FOUND');
    if (!product.isActive) throw new AppError('PRODUCT_UNAVAILABLE');

    const fields = parseInputSchema(product);
    if (!isCheckableForm(product, fields)) throw new AppError('PRODUCT_UNAVAILABLE');

    const normalized = normalizeRecipientInput(fields, body.input);
    if (!normalized.ok) throw new AppError('VALIDATION_ERROR', { fields: normalized.issues });

    if (product.deliveryType === 'GAME_ID') {
      await this.enforceLimit(gameRecipientCheckLimitKey(userId), GAME_RECIPIENT_CHECK_LIMIT);
      await this.enforceLimit(gameRecipientHourlyLimitKey(userId), GAME_RECIPIENT_HOURLY_LIMIT);
    }

    // One running check per user: a second one at the same time is 429 (audit M-1 (a)).
    const slot = await this.gate.acquire(userId);
    if (!('release' in slot)) {
      throw new AppError('RATE_LIMITED', undefined, { retryAfterSec: slot.retryAfterSec });
    }
    try {
      const result = await this.checks.check({ productId: product.id, input: normalized.input });
      const found = foundOrThrow(result);
      const recipientToken = await this.tokens.issue(
        userId,
        product.id,
        { ...normalized.input, displayName: found.displayName },
        found.providerRef,
      );
      // No photoUrl in phase 5 (plan Q12): third-party image hosts and CSP.
      const warnings = recipientWarningsOf(found.notices);
      return { recipientToken, displayName: found.displayName, warnings };
    } finally {
      await slot.release();
    }
  }

  private async enforceLimit(
    key: string,
    limit: { readonly max: number; readonly windowSec: number },
  ): Promise<void> {
    const hit = await this.counter.hit(key, limit.windowSec);
    if (hit.count > limit.max) {
      throw new AppError('RATE_LIMITED', undefined, { retryAfterSec: hit.ttlSec });
    }
  }
}

// A stored form that does not parse is a catalog bug, not the user's fault: 500 and a log line
// (the filter logs INTERNAL_ERROR), never a 400 that would blame the input.
function parseInputSchema(product: RecipientProduct): ProductInput {
  const parsed = ProductInputSchema.safeParse(product.inputSchema);
  if (!parsed.success) throw new Error('product input schema does not parse');
  return parsed.data;
}

// Which forms a token can be issued for: a game's (at least one field, none called `username`: the
// quote response tells Telegram recipients apart by that key) and the one-field
// Telegram form, whose key is the `username` the adapters and the purchase gate read. The other
// delivery types cannot be sold yet (the purchase gate knows only these two): nobody is looked up.
function isCheckableForm(product: RecipientProduct, fields: ProductInput): boolean {
  if (product.deliveryType === 'GAME_ID') {
    return fields.length > 0 && fields.every((field) => field.key !== 'username');
  }
  if (product.deliveryType !== 'TG_USERNAME') return false;
  const [field] = fields;
  return fields.length === 1 && field?.type === 'tgUsername' && field.key === 'username';
}

type FoundRecipient = Extract<RecipientCheckResult, { readonly status: 'FOUND' }>;

// Allow-list (audit L-3): only FOUND goes on to a token. A status added to the job contract later
// breaks this switch at compile time instead of slipping through (REFUSED was added this way).
function foundOrThrow(result: RecipientCheckResult): FoundRecipient {
  switch (result.status) {
    case 'FOUND':
      return result;
    case 'NOT_FOUND':
      throw new AppError('RECIPIENT_NOT_FOUND');
    case 'UNAVAILABLE':
      throw new AppError('RECIPIENT_CHECK_UNAVAILABLE');
    case 'REFUSED':
      return refused(result.reason);
    default:
      return unexpectedStatus(result);
  }
}

// One error per refusal reason; a reason added later breaks this switch at compile time.
function refused(reason: RecipientRefusalReason): never {
  switch (reason) {
    case 'HAS_PREMIUM':
      throw new AppError('RECIPIENT_HAS_PREMIUM');
    default:
      return unexpectedStatus(reason);
  }
}

// The value may hold a name or a provider handle: it is never put into the error or a log line.
function unexpectedStatus(result: never): never {
  void result;
  throw new Error('unexpected recipient check status');
}
