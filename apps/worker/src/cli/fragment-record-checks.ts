import type { FragmentRecorderClient } from './fragment-record-client';
import type { FlowDeps, FlowResult, RecordFn, RunInput } from './fragment-record-flow';
import { foundSecrets, readFound } from './fragment-record-read';

// The recorder's optional checks (owner 2026-12-02, Q-4 / Q-5), kept apart from the main flow:
// - --not-found-check: one search for a random username nobody owns (what "not found" looks like);
// - --recipient-age-check: after 10 minutes the search is repeated (is Fragment's `recipient` the
//   same?) and the owner's init is made again with the OLD `recipient`.
// Neither asks for a payment link; nothing is signed or sent.

/** How long the recipient age check waits (docs/suppliers/fragment.md §9 question 1). */
export const RECIPIENT_AGE_WAIT_MS = 10 * 60 * 1000;

/**
 * A random, well-formed username nobody is likely to own (letters first, 24 characters). Not a
 * secret, so Math.random is enough (node:crypto stays out of the recorder: fragment-record-safety).
 */
export function unusedUsername(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let name = 'nf';
  for (let i = 0; i < 22; i += 1) name += chars[Math.floor(Math.random() * chars.length)] ?? 'x';
  return name;
}

export interface CheckContext {
  readonly input: RunInput;
  readonly deps: FlowDeps;
  readonly result: FlowResult;
  readonly record: RecordFn;
  readonly client: FragmentRecorderClient;
  readonly hash: string;
}

/** --not-found-check: one search for a username nobody owns. */
export async function runNotFoundCheck(ctx: CheckContext): Promise<void> {
  if (ctx.input.notFoundCheck !== true) return;
  await ctx.record(
    'search-stars-not-found',
    await ctx.client.api(ctx.hash, 'searchStarsRecipient', {
      query: unusedUsername(),
      quantity: '',
    }),
  );
}

/** --recipient-age-check: the search and the owner's init again, 10 minutes later. */
export async function runAgeCheck(
  ctx: CheckContext,
  recipient: string | null,
  initFields: (recipient: string) => Record<string, string>,
): Promise<void> {
  const { input, deps, result, record, client, hash } = ctx;
  if (!input.recipientAgeCheck || !input.confirmNoPayment) return;
  if (recipient === null) {
    result.skipped.push('init-buy-stars-after-10min');
    return;
  }
  deps.note('waiting 10 minutes for the recipient age check');
  await deps.sleep(RECIPIENT_AGE_WAIT_MS);
  const again = await record(
    'search-stars-recipient-after-10min',
    await client.api(hash, 'searchStarsRecipient', { query: input.username, quantity: '' }),
  );
  const foundAgain = readFound(again.response.body);
  result.secrets.push(...foundSecrets(foundAgain));
  result.recipientStable = foundAgain !== null && foundAgain.recipient === recipient;
  await record(
    'init-buy-stars-after-10min',
    await client.api(hash, 'initBuyStarsRequest', initFields(recipient)),
  );
}
