import { useMatcherE2e } from '../../bank-feed/__tests__/matcher-e2e.harness';
import { randomBytes } from 'node:crypto';
import { PARSER_VERSION } from '../../bank-feed/parsers/parser-version';
import {
  HOUR,
  SENDER_ID,
  createCard,
  insertMessage,
  uniqueAmount,
} from '../../bank-feed/__tests__/matcher-e2e.fixtures';
import { bootReconcileWorker, type ReconcileWorker } from './reconcile-e2e.harness';

// The chain link of each card's first window message (docs/05 §10 chainBreak), read for all
// cards in ONE query on the real ggpin_test DB: the last PARSED message of the same card with a
// smaller Telegram id, whatever its age; another card's message never counts.
const t = useMatcherE2e();
let w: ReconcileWorker;

beforeAll(async () => {
  w = await bootReconcileWorker(t.env);
});

afterAll(async () => {
  await w.close();
});

it('links each card to its own last PARSED balance before the given id, null without one', async () => {
  const linked = await createCard(t.db);
  const fresh = await createCard(t.db);
  const other = await createCard(t.db);
  const old = { tgDate: new Date(Date.now() - 72 * HOUR) };
  await insertMessage(t.db, {
    card: linked,
    amountTiyin: uniqueAmount(),
    balanceAfterTiyin: 2_000_000n,
    ...old,
  });
  // The newest earlier one is the link, whatever its age (outside the 48 h window here).
  await insertMessage(t.db, {
    card: linked,
    amountTiyin: uniqueAmount(),
    balanceAfterTiyin: 3_000_000n,
    ...old,
  });
  // Inserted before `fresh`'s message: another card's earlier message is never its link.
  const ofOther = await insertMessage(t.db, {
    card: other,
    amountTiyin: uniqueAmount(),
    balanceAfterTiyin: 1_000_000n,
  });
  // CR #6 (round 5): a NEWER message of the same card that is not PARSED (it still carries a
  // balance) is never the link. Another sender, so its Telegram id can sit just below the first one.
  const skipped = await insertMessage(t.db, {
    card: other,
    amountTiyin: uniqueAmount(),
    balanceAfterTiyin: 1_500_000n,
  });
  await t.db.bankMessage.create({
    data: {
      source: 'UZCARD_BOT',
      senderId: SENDER_ID + 1n,
      tgMessageId: skipped.tgMessageId,
      tgDate: new Date(),
      textSha256: randomBytes(32).toString('hex'),
      parseStatus: 'REJECTED',
      rejectReason: 'EMPTY',
      parserVersion: PARSER_VERSION,
      cardId: linked.id,
      last4: linked.last4,
      balanceAfterTiyin: 7_777_777n,
    },
  });
  const firstOfLinked = await insertMessage(t.db, {
    card: linked,
    amountTiyin: uniqueAmount(),
    balanceAfterTiyin: 4_000_000n,
  });
  const firstOfFresh = await insertMessage(t.db, {
    card: fresh,
    amountTiyin: uniqueAmount(),
    balanceAfterTiyin: 9_000_000n,
  });

  const links = await w.repo.previousParsedBalances(
    new Map([
      [linked.id, firstOfLinked.tgMessageId],
      [fresh.id, firstOfFresh.tgMessageId],
      // Strictly before: a card's only message is not its own link.
      [other.id, ofOther.tgMessageId],
    ]),
  );
  expect(links).toEqual(
    new Map([
      [linked.id, 3_000_000n],
      [fresh.id, null],
      [other.id, null],
    ]),
  );
  await expect(w.repo.previousParsedBalances(new Map())).resolves.toEqual(new Map());
});

// CR #6 (round 5): a balance above 2^53 crosses the query as text and comes back exact. The bank
// text fixture cannot print such an amount, so the earlier PARSED row is written directly (another
// sender, its Telegram id just below the first one's).
it('returns a balance above Number.MAX_SAFE_INTEGER exactly', async () => {
  const card = await createCard(t.db);
  const huge = 9_007_199_254_740_993n;
  const first = await insertMessage(t.db, {
    card,
    amountTiyin: uniqueAmount(),
    balanceAfterTiyin: 5_000_000n,
  });
  await t.db.bankMessage.create({
    data: {
      source: 'UZCARD_BOT',
      senderId: SENDER_ID + 2n,
      tgMessageId: first.tgMessageId - 1n,
      tgDate: new Date(),
      textSha256: randomBytes(32).toString('hex'),
      parseStatus: 'PARSED',
      parserVersion: PARSER_VERSION,
      direction: 'CREDIT',
      amountTiyin: uniqueAmount(),
      balanceAfterTiyin: huge,
      last4: card.last4,
      bankTxnAt: new Date(),
      cardId: card.id,
    },
  });
  const links = await w.repo.previousParsedBalances(new Map([[card.id, first.tgMessageId]]));
  expect(links.get(card.id)).toBe(huge);
});
