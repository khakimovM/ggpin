import { useOpsE2e } from './ops-e2e.harness';

// The matcher's CARD_LIMIT review (migration 12 card cap, owner 2026-11-29) as the owner CLI
// lists it: the kind filter takes it and the line names it, like every other review kind.
const t = useOpsE2e();

describe('owner CLI: review:list and the CARD_LIMIT kind', () => {
  it('review:list --kind CARD_LIMIT shows the review with its kind', async () => {
    const card = await t.card();
    const message = await t.message({ card });
    const reviewId = await t.review(message.id, 'CARD_LIMIT', { cardId: card.id });
    const listed = await t.run(['review:list', '--kind', 'CARD_LIMIT', '--card', card.id]);
    expect(listed.code).toBe(0);
    const line = listed.out.find((l) => l.startsWith(reviewId));
    expect(line?.split(/\s+/)).toContain('CARD_LIMIT');
    // Another kind's filter does not show it.
    const other = await t.run(['review:list', '--kind', 'DAILY_LIMIT', '--card', card.id]);
    expect(other.out.some((l) => l.startsWith(reviewId))).toBe(false);
  });
});
