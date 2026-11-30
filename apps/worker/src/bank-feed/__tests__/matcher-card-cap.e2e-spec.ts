import { lockTopupCard, type TopupCard } from '@repo/db';
import { useMatcherE2e } from './matcher-e2e.harness';
import {
  HOUR,
  createCard,
  createIntent,
  createUser,
  insertMessage,
  uniqueAmount,
} from './matcher-e2e.fixtures';

const t = useMatcherE2e();

interface PayOptions {
  readonly card: TopupCard;
  readonly amountTiyin: bigint;
  /** Balance before this payment (the chain of the card's messages). */
  readonly before?: bigint;
  /** Expired 1.5 h ago: past the 1 h capacity hold, inside the 24 h grace. */
  readonly late?: boolean;
}

/** One transfer for a request of the same amount on `card`, processed by the matcher. */
async function pay(opts: PayOptions) {
  const user = await createUser(t.db);
  const intent = await createIntent(t.db, user.id, opts.card.id, {
    amountTiyin: opts.amountTiyin,
    ...(opts.late === true
      ? { status: 'EXPIRED' as const, createdAt: new Date(Date.now() - 2 * HOUR) }
      : {}),
  });
  const balanceAfterTiyin = (opts.before ?? 0n) + opts.amountTiyin;
  const message = await insertMessage(t.db, {
    card: opts.card,
    amountTiyin: opts.amountTiyin,
    balanceAfterTiyin,
  });
  await t.a.matcher.process(message.id, false);
  await t.checkLimits(message.id);
  const outcome = await t.outcome(message.id);
  return { user, intent, message, outcome, balanceAfterTiyin };
}

/** The owner alert a CARD_LIMIT review raises: `cardLimit`, refId = the review. */
async function expectCardLimitAlert(reviewId: string | undefined): Promise<void> {
  expect(reviewId).toBeDefined();
  const alert = 'cardLimit';
  const job = await t.notifyJob(`alert-${alert}-${reviewId ?? ''}`);
  expect(job?.data).toEqual({ kind: 'OWNER_ALERT', alert, refId: reviewId });
}

/** Until some backend waits for an advisory lock (the matcher behind the holder); 2 s at most. */
async function waitForAdvisoryWaiter(): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const rows = await t.db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND wait_event = 'advisory' AND datname = current_database()`;
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('the matcher never waited for the card lock');
}

describe('matcher: the card receive limit before an automatic credit (migration 12 card cap)', () => {
  it('within the limit (exactly at it): credited automatically', async () => {
    const amountTiyin = uniqueAmount();
    const card = await createCard(t.db, { limitTiyin: amountTiyin });
    const { outcome, user, intent } = await pay({ card, amountTiyin });
    expect(outcome?.outcome).toBe('CREDITED');
    expect(outcome?.payment?.status).toBe('CONFIRMED');
    expect(await t.ledger(user.id)).toHaveLength(1);
    const after = await t.db.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
    expect(after.status).toBe('PAID');
  });

  it('100 tiyin (1 so‘m) past the limit: a CARD_LIMIT review and its alert, no payment, no money', async () => {
    const amountTiyin = uniqueAmount();
    const card = await createCard(t.db, { limitTiyin: amountTiyin - 100n });
    const { outcome, user, intent } = await pay({ card, amountTiyin });
    expect(outcome?.outcome).toBe('REVIEW');
    expect(outcome?.review).toMatchObject({
      kind: 'CARD_LIMIT',
      status: 'OPEN',
      cardId: card.id,
      intentId: intent.id,
    });
    expect(outcome?.paymentId).toBeNull();
    expect(await t.db.payment.count({ where: { userId: user.id } })).toBe(0);
    expect(await t.ledger(user.id)).toHaveLength(0);
    // The request is left as it was: the owner decides (review:credit is not capped).
    const after = await t.db.paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
    expect(after.status).toBe('PENDING');
    await expectCardLimitAlert(outcome?.review?.id);
  });

  it('counts the money already confirmed on the card: the second credit past the limit is reviewed', async () => {
    const card = await createCard(t.db, { limitTiyin: 9_000_000n });
    const first = await pay({ card, amountTiyin: uniqueAmount() });
    expect(first.outcome?.outcome).toBe('CREDITED');
    const second = await pay({
      card,
      amountTiyin: uniqueAmount(),
      before: first.balanceAfterTiyin,
    });
    expect(second.outcome?.review?.kind).toBe('CARD_LIMIT');
    expect(await t.ledger(second.user.id)).toHaveLength(0);
  });

  it('a late payment past the limit is reviewed too (owner 2026-11-29), never lateOverLimit', async () => {
    const card = await createCard(t.db, { limitTiyin: 4_000_000n });
    const { outcome, user } = await pay({ card, amountTiyin: uniqueAmount(), late: true });
    expect(outcome?.review?.kind).toBe('CARD_LIMIT');
    expect(await t.ledger(user.id)).toHaveLength(0);
    await expectCardLimitAlert(outcome?.review?.id);
    // No payment, so no lateOverLimit (its refId is a payment); the received money still fills
    // the card (D-45: the bank counts it, credited or not).
    const after = await t.db.topupCard.findUniqueOrThrow({ where: { id: card.id } });
    expect(after.status).toBe('FULL');
  });

  it('a limit lowered by a transaction holding the card lock is the limit the matcher uses (SA C2-2)', async () => {
    const amountTiyin = uniqueAmount();
    const card = await createCard(t.db, { limitTiyin: amountTiyin * 2n });
    const user = await createUser(t.db);
    const intent = await createIntent(t.db, user.id, card.id, { amountTiyin });
    const message = await insertMessage(t.db, {
      card,
      amountTiyin,
      balanceAfterTiyin: amountTiyin,
    });
    // card:limit (api card-admin change()): card lock, then the update, committed only after the
    // matcher is already waiting for that lock. The matcher's card row must be read after it.
    const gate = { locked: (): void => undefined, release: (): void => undefined };
    const locked = new Promise<void>((resolve) => (gate.locked = resolve));
    const released = new Promise<void>((resolve) => (gate.release = resolve));
    const holder = t.db.$transaction(
      async (tx) => {
        await lockTopupCard(tx, card.id);
        await tx.topupCard.update({
          where: { id: card.id },
          data: { receiveLimitTiyin: amountTiyin - 100n },
        });
        gate.locked();
        await released;
      },
      { timeout: 20_000 },
    );
    await locked;
    const processing = t.a.matcher.process(message.id, false);
    await waitForAdvisoryWaiter();
    gate.release();
    await holder;
    await processing;
    const outcome = await t.outcome(message.id);
    expect(outcome?.review).toMatchObject({ kind: 'CARD_LIMIT', intentId: intent.id });
    expect(await t.db.payment.count({ where: { userId: user.id } })).toBe(0);
    expect(await t.ledger(user.id)).toHaveLength(0);
  });

  it('a replay of the reviewed message changes nothing (one review, still no payment)', async () => {
    const card = await createCard(t.db, { limitTiyin: 1_000_000n });
    const { message, outcome, user } = await pay({ card, amountTiyin: uniqueAmount() });
    expect(outcome?.review?.kind).toBe('CARD_LIMIT');
    await expect(t.a.matcher.process(message.id, false)).resolves.toBe('ALREADY_PROCESSED');
    await t.checkLimits(message.id);
    expect(await t.db.paymentReview.count({ where: { bankMessageId: message.id } })).toBe(1);
    expect(await t.ledger(user.id)).toHaveLength(0);
  });
});
