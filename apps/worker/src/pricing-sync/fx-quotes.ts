import type { Logger } from '@nestjs/common';
import {
  FxQuoteSchema,
  SOURCED_FX_PAIRS,
  type FxQuote,
  type SourcedFxPair,
} from './fx-sources/fx-source';

/**
 * A source answer is untrusted even when typed: each quote is re-validated, and a pair that is
 * invalid or appears twice is dropped (logged without guessing which copy is right). Shared by
 * the dry-run sync (fx-sync.service.ts) and the live one (live-fx-sync.ts).
 */
export function validFxQuotes(
  raw: readonly unknown[],
  sourceName: string,
  logger: Pick<Logger, 'warn'>,
): Map<SourcedFxPair, FxQuote> {
  const byPair = new Map<SourcedFxPair, FxQuote>();
  const duplicated = new Set<SourcedFxPair>();
  for (const item of raw) {
    const parsed = FxQuoteSchema.safeParse(item);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue === undefined ? '' : `${issue.path.map(String).join('.')}: `;
      logger.warn(
        `fx sync: invalid quote from ${sourceName} (${where}${issue?.message ?? 'invalid'})`,
      );
      continue;
    }
    if (byPair.has(parsed.data.pair)) duplicated.add(parsed.data.pair);
    byPair.set(parsed.data.pair, parsed.data);
  }
  for (const pair of duplicated) {
    logger.warn(`fx sync: ${sourceName} quoted ${pair} more than once; not written`);
    byPair.delete(pair);
  }
  for (const pair of SOURCED_FX_PAIRS) {
    if (!byPair.has(pair) && !duplicated.has(pair)) {
      logger.warn(`fx sync: ${sourceName} returned no valid ${pair} rate`);
    }
  }
  return byPair;
}
