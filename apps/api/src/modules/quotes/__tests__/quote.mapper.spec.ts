import type { Quote } from '@repo/db';
import { MoneyError } from '@repo/shared';
import { z } from 'zod';
import { toQuoteResponse } from '../entities/quote.mapper';
import { NOW } from './quotes.fixtures';

// FROZEN: how web tabs opened before D-107 read `recipient` (strict: one unknown key fails the whole
// quote). Written out here on purpose; it must not follow the shared schema.
const PRE_D107_RECIPIENT = z.strictObject({
  username: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{4,31}$/),
  displayName: z.string().trim().min(1).max(128),
});

describe('toQuoteResponse', () => {
  it('drops every cost-side column of the row, and the photo URL of the recipient', () => {
    const row = {
      id: 'q9',
      userId: 'u1',
      productId: 'p1',
      skuId: 's50',
      quantity: 50,
      recipient: { username: 'aziz_k', displayName: 'Aziz', photoUrl: 'https://x.test/a.png' },
      costCurrency: 'TON',
      costMinor: 1n,
      fxRateId: 'fx',
      costSnapshotId: 'snap',
      priceTiyin: 700_000n,
      maxCostMinor: 2n,
      discountCodeId: null,
      expiresAt: NOW,
      usedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    } as unknown as Quote;
    const out = toQuoteResponse(row);
    expect(Object.keys(out).sort()).toEqual([
      'currency',
      'discountTiyin',
      'expiresAt',
      'priceTiyin',
      'quoteId',
      'recipient',
      'totalTiyin',
    ]);
    expect(out.recipient).toStrictEqual({ username: 'aziz_k', displayName: 'Aziz' });
    expect(() => PRE_D107_RECIPIENT.parse(out.recipient)).not.toThrow();
    expect(JSON.stringify(out)).not.toMatch(/snap|"fx"|maxCost|costMinor/);
  });

  // The total goes through the shared money module, which refuses a negative price instead of
  // printing it, so a corrupt row can never reach a client as a negative amount to pay.
  it('refuses a row whose price is negative', () => {
    const row = {
      id: 'q9',
      priceTiyin: -1n,
      expiresAt: NOW,
      recipient: { username: 'aziz_k', displayName: 'Aziz' },
    } as unknown as Quote;
    expect(() => toQuoteResponse(row)).toThrow(MoneyError);
  });
});
