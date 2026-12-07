import { describe, it } from 'vitest';
import type { CoinKind, LedgerKind } from '../src/index';
import { expectCheck } from './check-helpers';
import { db } from './client';
import {
  FACTORY_MAX_DISCOUNT,
  createIntent,
  createOrder,
  createQuote,
  createUser,
} from './factories';
import { bypassingGuards } from './order-fixtures';

let ref = 0;
const ledger = (userId: string, kind: LedgerKind, amountTiyin: bigint) =>
  db.ledgerEntry.create({
    data: { userId, kind, amountTiyin, refType: 'TEST', refId: `r${++ref}` },
  });
// The sign CHECK is what is under test. A PURCHASE that the CHECK accepts would still be refused at
// COMMIT without its order (D-60, order-purchase-ledger-check.e2e.test.ts), and a TOPUP without its
// CONFIRMED payment (p11_ledger_links), so the accepted one is written with the triggers off: CHECK
// constraints are not triggers and stay on.
// Since phase 10 S3 a REFERRAL_BONUS is refused at COMMIT unless a delivery's OrderReward decided
// it (p10_rewards_guard), so it is written the same way.
const accepted = (userId: string, kind: LedgerKind, amountTiyin: bigint) =>
  kind === 'PURCHASE' || kind === 'TOPUP' || kind === 'REFERRAL_BONUS'
    ? bypassingGuards((tx) =>
        tx.ledgerEntry.create({
          data: { userId, kind, amountTiyin, refType: 'TEST', refId: `r${++ref}` },
        }),
      )
    : ledger(userId, kind, amountTiyin);
// Since phase 10 a coin entry names its cause by kind (CoinEntry_ref_type_check) and a SPEND is the
// price of a discount code (CoinEntry_spend_check, deferred). The sign CHECK is what is under test, so
// each kind gets a refType it may carry, and the accepted SPEND is written with the triggers off.
const COIN_REF: Record<CoinKind, string> = {
  EARN: 'ORDER',
  SPEND: 'DISCOUNT_CODE',
  EXPIRE: 'ORDER', // EXPIRE is refused by CoinEntry_ref_type_check whatever its refType
  ADJUSTMENT: 'ADMIN_ACTION',
  REVERSAL: 'ORDER',
};
const coinData = (userId: string, kind: CoinKind, amount: bigint) => ({
  userId,
  kind,
  coins: amount,
  refType: COIN_REF[kind],
  refId: `c${++ref}`,
});
const coins = (userId: string, kind: CoinKind, amount: bigint) =>
  db.coinEntry.create({ data: coinData(userId, kind, amount) });

describe('LedgerEntry sign per kind', () => {
  const POSITIVE: LedgerKind[] = ['TOPUP', 'REFUND', 'REFERRAL_BONUS'];
  const NEGATIVE: LedgerKind[] = ['TOPUP_REVERSAL', 'PURCHASE', 'REFERRAL_BONUS_REVERSAL'];

  it.each(POSITIVE)('%s accepts + and rejects - and 0', async (kind) => {
    const { id } = await createUser();
    await accepted(id, kind, 1n);
    await expectCheck(ledger(id, kind, -1n), 'LedgerEntry_amount_sign_check');
    await expectCheck(ledger(id, kind, 0n), 'LedgerEntry_amount_sign_check');
  });

  it.each(NEGATIVE)('%s accepts - and rejects + and 0', async (kind) => {
    const { id } = await createUser();
    await accepted(id, kind, -1n);
    await expectCheck(ledger(id, kind, 1n), 'LedgerEntry_amount_sign_check');
    await expectCheck(ledger(id, kind, 0n), 'LedgerEntry_amount_sign_check');
  });

  it('ADJUSTMENT accepts either sign but not zero', async () => {
    const { id } = await createUser();
    await ledger(id, 'ADJUSTMENT', 5n);
    await ledger(id, 'ADJUSTMENT', -5n);
    await expectCheck(ledger(id, 'ADJUSTMENT', 0n), 'LedgerEntry_amount_sign_check');
  });
});

describe('CoinEntry sign per kind', () => {
  it('EARN > 0; SPEND and EXPIRE < 0; ADJUSTMENT and REVERSAL <> 0', async () => {
    const { id } = await createUser();
    // A cashback EARN needs its OrderReward at COMMIT (p10_rewards_guard): triggers off here too.
    await bypassingGuards((tx) => tx.coinEntry.create({ data: coinData(id, 'EARN', 1n) }));
    await bypassingGuards((tx) => tx.coinEntry.create({ data: coinData(id, 'SPEND', -1n) }));
    // A sign-correct EXPIRE is still refused: nothing may expire coins yet (owner 2026-11-27).
    await expectCheck(coins(id, 'EXPIRE', -1n), 'CoinEntry_ref_type_check');
    await coins(id, 'ADJUSTMENT', -3n);
    await coins(id, 'REVERSAL', -1n);
    for (const [kind, bad] of [
      ['EARN', -1n],
      ['EARN', 0n],
      ['SPEND', 1n],
      ['EXPIRE', 0n],
      ['ADJUSTMENT', 0n],
      ['REVERSAL', 0n],
    ] as const) {
      await expectCheck(coins(id, kind, bad), 'CoinEntry_coins_sign_check');
    }
  });
});

// Since phase 5 the purchase columns of Order and Quote are immutable (GG001 triggers), so these
// CHECKs are exercised on INSERT: the same constraints, the same bad values, a new row each time.
// The triggers have their own matrix in check-constraints-orders.e2e.test.ts.
describe('order and quote amounts', () => {
  const PRICE = 5_000_000n; // the factory's priceTiyin
  const COST = 1_000_000_000n; // the factory's costMinor

  it('Order rejects zero quantity, non-positive price/cost and maxCost below cost', async () => {
    const user = await createUser();
    for (const bad of [
      { quantity: 0 },
      { priceTiyin: 0n },
      { costMinor: 0n },
      { costMinor: 10n, maxCostMinor: 9n },
    ]) {
      // Unguarded: an order that differs from its quote is refused by the order guard first (Z4).
      await expectCheck(
        createOrder(user, undefined, bad, { unguarded: true }),
        'Order_amounts_check',
      );
    }
  });

  it('Order discount must be below the price: a 100% discount cannot write its PURCHASE entry', async () => {
    const user = await createUser();
    // The largest discount a factory code gives (Quote_discount_guard: min(cap, 5% of the price)).
    await createOrder(user, undefined, { discountTiyin: FACTORY_MAX_DISCOUNT });
    for (const discountTiyin of [PRICE, PRICE + 1n, -1n]) {
      // Unguarded: since phase 10 the order guard demands the quote's discount first (its quote cannot
      // hold such a discount: Quote_discount_check), so the CHECK is reached only without the triggers.
      await expectCheck(
        createOrder(user, undefined, { discountTiyin }, { unguarded: true }),
        'Order_discount_check',
      );
    }
  });

  it('Quote rejects zero quantity, non-positive price and maxCost below cost', async () => {
    const user = await createUser();
    for (const bad of [
      { quantity: 0 },
      { priceTiyin: 0n },
      { costMinor: 0n },
      { maxCostMinor: COST - 1n },
    ]) {
      await expectCheck(createQuote(user.id, bad), 'Quote_amounts_check');
    }
  });

  it('PaymentIntent and Payment reject non-positive amounts', async () => {
    const user = await createUser();
    await expectCheck(
      db.paymentIntent.create({
        data: {
          userId: user.id,
          provider: 'CLICK',
          amountTiyin: 0n,
          purpose: 'TOPUP',
          idempotencyKey: 'k0',
          requestHash: 'h',
          expiresAt: new Date(Date.now() + 1000),
        },
      }),
      'PaymentIntent_amount_check',
    );
    const intent = await createIntent(user.id);
    await expectCheck(
      db.payment.create({
        data: {
          intentId: intent.id,
          userId: user.id,
          provider: 'CLICK',
          providerTxnId: 't0',
          amountTiyin: -1n,
          status: 'CREATED',
          raw: {},
        },
      }),
      'Payment_amount_check',
    );
  });
});
