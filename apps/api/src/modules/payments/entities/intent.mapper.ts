import type { TopupCard } from '@repo/db';
import {
  MiniAppTopupIntentCreatedSchema,
  MiniAppTopupIntentSchema,
  TopupIntentCreatedSchema,
  TopupIntentSchema,
  shortHolderName,
  type MiniAppTopupIntent,
  type MiniAppTopupIntentCreated,
  type TopupCardView,
  type TopupIntent,
  type TopupIntentCreated,
} from '@repo/shared';
import type { AuthUser } from '../../../common/auth/auth-user';
import type { IntentWithCard } from '../topup-intents.repository';

// The only places a PaymentIntent row becomes a public shape. Fields are listed one by one so
// the token hash, idempotency key, request hash, reservation and user id never reach the wire,
// and every result is parsed with the shared contract schema (a drift is a 500, not a leak).

/**
 * Who reads the answer: the session channel from the verified token (UserAuthGuard), never a
 * client header. A Mini App (`tg`) session never gets the card: Telegram blocks bots whose Mini
 * App shows card numbers (owner, 2026-12-02, D-84); it pays on the site's pay page instead.
 */
export type IntentAudience = AuthUser['channel'];

export type TopupIntentCreatedView = TopupIntentCreated | MiniAppTopupIntentCreated;
export type TopupIntentView = TopupIntent | MiniAppTopupIntent;

/** Our receiving card as its PENDING request's owner sees it: short holder name only. */
export function toCardView(card: TopupCard): TopupCardView {
  return { bank: card.bank, number: card.pan, holderName: shortHolderName(card.holderName) };
}

/** The card is shown only while the request waits for money (docs/04). */
export function cardWhilePending(row: IntentWithCard): TopupCardView | null {
  if (row.status !== 'PENDING') return null;
  if (row.card === null) throw new Error(`P2P intent ${row.id} has no card`);
  return toCardView(row.card);
}

function baseOf(row: IntentWithCard): bigint {
  // A CHECK makes it NOT NULL for P2P_CARD; the repository only returns P2P intents.
  if (row.baseAmountTiyin === null) throw new Error(`P2P intent ${row.id} has no base amount`);
  return row.baseAmountTiyin;
}

export function toTopupIntentCreated(
  row: IntentWithCard,
  redirectUrl: string,
  audience: IntentAudience,
): TopupIntentCreatedView {
  const body = {
    intentId: row.id,
    status: row.status,
    baseAmountTiyin: baseOf(row).toString(),
    payAmountTiyin: row.amountTiyin.toString(),
    expiresAt: row.expiresAt.toISOString(),
    redirectUrl,
    currency: 'UZS',
  };
  // Fail closed: only an explicit web session gets the card; any other value (the Mini App, or
  // anything unexpected) takes the branch that never reads row.card.
  return audience === 'web'
    ? TopupIntentCreatedSchema.parse({ ...body, card: cardWhilePending(row) })
    : MiniAppTopupIntentCreatedSchema.parse({ ...body, card: null });
}

export function toTopupIntent(row: IntentWithCard, audience: IntentAudience): TopupIntentView {
  const paid = row.status === 'PAID';
  const body = {
    intentId: row.id,
    status: row.status,
    baseAmountTiyin: baseOf(row).toString(),
    payAmountTiyin: row.amountTiyin.toString(),
    expiresAt: row.expiresAt.toISOString(),
    paidAt: paid && row.paidAt !== null ? row.paidAt.toISOString() : null,
    // A payment credited to an intent carries exactly the intent's pay amount: the database
    // refuses any other (Payment_consistency_guard, GG004), so the credit IS amountTiyin.
    creditedTiyin: paid ? row.amountTiyin.toString() : null,
    currency: 'UZS',
  };
  return audience === 'web'
    ? TopupIntentSchema.parse({ ...body, card: cardWhilePending(row) })
    : MiniAppTopupIntentSchema.parse({ ...body, card: null });
}
