// Shared fakes of the TopupIntentsService unit specs (split out to keep each file short).
import type { PaymentIntent } from '@repo/db';
import type { CreateTopupIntentBody } from '@repo/shared';
import { AppError } from '../../../common/exceptions/app-error';
import { buildTestEnv } from '../../../config/__tests__/test-env';
import type { BankFeedHealth } from '../bank-feed-health';
import type { CardReservedAlert } from '../card-reserved-alert';
import { type AllocationRequest, type CardPoolService } from '../card-pool.service';
import type { TopupIntentsRepository, IntentWithCard } from '../topup-intents.repository';
import { TopupIntentsService, topupRequestHash } from '../topup-intents.service';
import type { TopupLimits } from '../topup-limits';
import { cardRow } from './payments.fixtures';

export const NOW = new Date('2026-11-05T10:00:00.000Z');
export const BODY: CreateTopupIntentBody = {
  provider: 'P2P_CARD',
  amountTiyin: '2000000',
  purpose: 'TOPUP',
};
export const OWNER = {
  id: 'u1',
  createdAt: new Date('2026-01-01'),
  locale: 'uz' as const,
  firstName: 'Ali',
  username: null,
};

export function row(overrides: Partial<IntentWithCard> = {}): IntentWithCard {
  return {
    id: 'intent_1',
    userId: 'u1',
    provider: 'P2P_CARD',
    amountTiyin: 2_034_100n,
    status: 'PENDING',
    purpose: 'TOPUP',
    quoteId: null,
    idempotencyKey: 'key-00000001',
    requestHash: topupRequestHash(BODY),
    expiresAt: new Date(NOW.getTime() + 1_800_000),
    cardId: 'card_a',
    baseAmountTiyin: 2_000_000n,
    paidAt: null,
    reservedUntil: new Date(NOW.getTime() + 1_800_000 + 86_400_000),
    payTokenHash: 'a'.repeat(64),
    createdAt: NOW,
    updatedAt: NOW,
    card: cardRow(),
    ...overrides,
  };
}

export function setup() {
  const calls: string[] = [];
  const repo = {
    findOwner: jest.fn(() => Promise.resolve(OWNER)),
    findByKey: jest.fn((): Promise<IntentWithCard | null> => Promise.resolve(null)),
    findPending: jest.fn((): Promise<PaymentIntent | null> => {
      calls.push('pending');
      return Promise.resolve(null);
    }),
    expireOverdue: jest.fn((_now: Date, scope: { userId?: string; id?: string }) => {
      calls.push(scope.id === undefined ? 'expire:user' : 'expire:intent');
      return Promise.resolve(0);
    }),
    rotateToken: jest.fn(() => Promise.resolve(true)),
    findOwn: jest.fn((): Promise<IntentWithCard | null> => Promise.resolve(row())),
    listOwn: jest.fn((): Promise<IntentWithCard[]> => Promise.resolve([row()])),
    cancel: jest.fn((): Promise<boolean> => {
      calls.push('cancel');
      return Promise.resolve(true);
    }),
  };
  const step = (name: string) => (): Promise<void> => {
    calls.push(name);
    return Promise.resolve();
  };
  const limits = {
    enforceReservations: jest.fn(step('reservations')),
    enforceAmount: jest.fn(step('amount')),
  };
  const bankFeed = {
    isAlive: jest.fn((): Promise<boolean> => {
      calls.push('heartbeat');
      return Promise.resolve(true);
    }),
  };
  const cards = {
    allocate: jest.fn((request: AllocationRequest): Promise<IntentWithCard> => {
      calls.push('allocate');
      return Promise.resolve(row({ payTokenHash: request.hashFor('intent_1') }));
    }),
  };
  const reservedAlert = {
    checkAfterCreate: jest.fn((): Promise<void> => {
      calls.push('reservedCheck');
      return Promise.resolve();
    }),
  };
  const service = new TopupIntentsService(
    repo as unknown as TopupIntentsRepository,
    limits as unknown as TopupLimits,
    cards as unknown as CardPoolService,
    bankFeed as unknown as BankFeedHealth,
    reservedAlert as unknown as CardReservedAlert,
    buildTestEnv(),
    { now: () => NOW },
  );
  return { service, repo, limits, bankFeed, cards, reservedAlert, calls };
}

export async function codeOf(
  promise: Promise<unknown>,
): Promise<{ code: string; details: unknown }> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(error instanceof AppError)) throw new Error('expected an AppError');
  return { code: error.code, details: error.details };
}
