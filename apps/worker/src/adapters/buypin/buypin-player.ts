import { RecipientSchema, recipientFieldsOf, type RecipientCheckResult } from '@repo/shared';
import type { RecipientCheckMoment } from '../fulfillment-adapter';
import { buypinGameNeedsZone, buypinPlayersOf, type BuypinGame } from './buypin-games';
import { BuypinError, type BuypinAnswer } from './buypin-http';
import { isRefusalBody, parsePlayerName } from './buypin-parsers';

// Who is this player? (D-108 (5): no pack is sold without the name check.) The rule above all: never
// a false FOUND. NOT_FOUND is said only with evidence; everything else is "could not tell".
//
// BuyPin's docs give 422 two meanings with one status: "this game has no validator configured" and
// "validation failed". Its message text is not documented, so it is not read. What tells them apart
// is what we have SEEN: once this game returned a name in this process, it does have a validator,
// and a 422 with BuyPin's error body then means this player failed the check (NOT_FOUND). Before
// that a 422 proves nothing about the player (UNAVAILABLE: "try again later").
//
// Even then a 422 is an inference, so it is not called NOT_FOUND here but NOT_RECOGNIZED, which is
// no RecipientCheckResult: the adapter has to say in recipientResult() whether money has been
// taken. Before the payment it is NOT_FOUND (the customer corrects the id); after it, "could not
// tell": a paid order must not become FAILED because BuyPin's validator had a bad day.

export interface BuypinPlayer {
  readonly playerId: string;
  readonly zone: string | null;
}

type Found = Extract<RecipientCheckResult, { status: 'FOUND' }>;

/** What BuyPin said about a player; see the header for NOT_RECOGNIZED. */
export type BuypinPlayerCheck =
  Found | { readonly status: 'NOT_RECOGNIZED' } | { readonly status: 'UNAVAILABLE' };

const UNAVAILABLE = Object.freeze({ status: 'UNAVAILABLE' } as const);
const NOT_RECOGNIZED = Object.freeze({ status: 'NOT_RECOGNIZED' } as const);

/** The adapter's answer (FulfillmentAdapter.validateRecipient) for a check made at `moment`. */
export function recipientResult(
  check: BuypinPlayerCheck,
  moment: RecipientCheckMoment,
): RecipientCheckResult {
  if (check.status !== 'NOT_RECOGNIZED') return check;
  return { status: moment === 'BEFORE_PAYMENT' ? 'NOT_FOUND' : 'UNAVAILABLE' };
}

/** An id or a zone as the catalog's form takes it: one token of letters, digits, `_` and `-`. */
const PLAYER_TOKEN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The player of a form or of a stored recipient: `playerId` and, for a game with zones, `zone` (the
 * two field names never change between orders: the rival check compares them). Null for any other
 * form: a catalog mistake, never an answer about a person.
 */
export function buypinPlayerOf(
  fields: Readonly<Record<string, string | undefined>>,
): BuypinPlayer | null {
  const { playerId, zone, ...rest } = recipientFieldsOf(fields);
  if (playerId === undefined || Object.keys(rest).length > 0) return null;
  return { playerId, zone: zone ?? null };
}

/** True when the question fits the game: a zone exactly where the game has one. */
export function isAskable(game: BuypinGame, { playerId, zone }: BuypinPlayer): boolean {
  if (!PLAYER_TOKEN.test(playerId)) return false;
  return buypinGameNeedsZone(game) ? zone !== null && PLAYER_TOKEN.test(zone) : zone === null;
}

// Controls, format marks (zero-width, bidi), unassigned and private characters, plus the letters
// that draw nothing (Hangul fillers, variation selectors: Default_Ignorable; the blank Braille cell).
const DRAWS_NOTHING = /[\p{C}\p{Default_Ignorable_Code_Point}⠀]/gu;

/** A raw name longer than this is not cleaned at all: the work on BuyPin's text stays bounded. */
export const MAX_RAW_NAME_LENGTH = 512;

/** The name to show the customer, or null when nothing of it can be seen. */
export function visibleName(raw: string): string | null {
  if (raw.length > MAX_RAW_NAME_LENGTH) return null;
  const name = raw.replace(/\s+/gu, ' ').replace(DRAWS_NOTHING, '').trim().normalize('NFC');
  // The shared rule of every stored name: something must be drawn, at most 128 characters.
  return RecipientSchema.shape.displayName.safeParse(name).data ?? null;
}

/** Texts a validator puts where a name is missing. */
const FILLERS: ReadonlySet<string> = new Set([
  'n/a',
  'na',
  'nan',
  'null',
  '(null)',
  'undefined',
  'unknown',
  'none',
  'not found',
  'player not found',
]);
const ONLY_DASHES = /^[-_.?*\s]+$/;
/** The label of an id (`ID 512345678`), after lettersAndDigits. */
const ID_LABEL = /^(?:player|user|game)?u?id/;

const lettersAndDigits = (text: string): string =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** A filler, or our own question sent back (the id, the zone or both, labelled or not): nobody. */
function saysNothing(name: string, { playerId, zone }: BuypinPlayer): boolean {
  if (FILLERS.has(name.toLowerCase()) || ONLY_DASHES.test(name)) return true;
  const asked =
    zone === null ? [playerId] : [playerId, zone, `${playerId}${zone}`, `${zone}${playerId}`];
  const echoes = asked.map(lettersAndDigits);
  const said = lettersAndDigits(name);
  return echoes.includes(said) || echoes.includes(said.replace(ID_LABEL, ''));
}

/**
 * The handle of a player: whose player ids they are and every value, so another zone is another
 * recipient, and a player found through one PUBG list is the same one for the other.
 */
export function buypinPlayerRef(game: BuypinGame, { playerId, zone }: BuypinPlayer): string {
  return [buypinPlayersOf(game), playerId, ...(zone === null ? [] : [zone])].join('/');
}

/** Reads the answers of validate-player; remembers which games were seen to have a validator. */
export class BuypinPlayerVerdicts {
  private readonly validatorSeen = new Set<BuypinGame>();

  resultOf(game: BuypinGame, player: BuypinPlayer, answer: BuypinAnswer): BuypinPlayerCheck {
    if (answer.status === 422) {
      const meant = this.validatorSeen.has(game) && isRefusalBody(answer.json);
      return meant ? NOT_RECOGNIZED : UNAVAILABLE;
    }
    if (answer.status !== 200) return UNAVAILABLE;
    const displayName = visibleName(parsePlayerName(answer.json) ?? '');
    // The player may exist, but a name nobody can read cannot be confirmed (CLAUDE.md §5.8).
    if (displayName === null || saysNothing(displayName, player)) return UNAVAILABLE;
    this.validatorSeen.add(game);
    return { status: 'FOUND', providerRef: buypinPlayerRef(game, player), displayName };
  }

  /** Every failure of the exchange itself is "could not tell"; anything else is our bug. */
  failed(error: unknown): BuypinPlayerCheck {
    if (error instanceof BuypinError) return UNAVAILABLE;
    throw error;
  }
}
