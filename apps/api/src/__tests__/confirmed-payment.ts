import { randomBytes } from 'node:crypto';
import type { PrismaService } from '../infra/prisma/prisma.service';

type Db = PrismaService['client'];

const FAR_FUTURE = new Date('2099-01-01T00:00:00.000Z');

/**
 * A CONFIRMED payment of `userId` for exactly `amountTiyin` (a CLICK request and its payment, like
 * a provider top-up), for e2e suites that need money in the wallet but do not test the top-up path.
 * A TOPUP ledger entry must point at such a payment (LedgerEntry_topup_payment_check, migration
 * p11_ledger_links), so funding fixtures write this row first and the TOPUP after it. `id` lets a
 * suite keep the payment id it asserts on (GET /me/ledger shows it as paymentId).
 */
export async function createConfirmedPayment(
  db: Db,
  userId: string,
  amountTiyin: bigint,
  id?: string,
): Promise<string> {
  const tag = randomBytes(6).toString('hex');
  const intent = await db.paymentIntent.create({
    data: {
      userId,
      provider: 'CLICK',
      amountTiyin,
      status: 'PENDING',
      purpose: 'TOPUP',
      idempotencyKey: `idem_${tag}`,
      requestHash: `hash_${tag}`,
      expiresAt: FAR_FUTURE,
    },
  });
  const payment = await db.payment.create({
    data: {
      ...(id === undefined ? {} : { id }),
      intentId: intent.id,
      userId,
      provider: 'CLICK',
      providerTxnId: `click_${tag}`,
      amountTiyin,
      status: 'CONFIRMED',
      raw: {},
      confirmedAt: new Date(),
    },
    select: { id: true },
  });
  return payment.id;
}
