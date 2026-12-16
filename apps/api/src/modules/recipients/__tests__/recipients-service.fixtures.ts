import type { RecipientCheckRequest, RecipientCheckResult } from '@repo/shared';
import { AppError } from '../../../common/exceptions/app-error';
import type { FixedWindowCounter } from '../../../infra/redis/fixed-window-counter';
import type { RecipientCheckClient } from '../recipient-check.client';
import type { RecipientCheckGate } from '../recipient-check.gate';
import type { RecipientTokenStore } from '../recipient-token.store';
import type { RecipientProduct, RecipientsRepository } from '../recipients.repository';
import { RecipientsService } from '../recipients.service';

// RecipientsService over fakes that write down the order of what it does.

const TG_FORM = [{ key: 'username', type: 'tgUsername', label: 'fields.tgUsername' }];
export const TG_KEY_FORM = [{ key: 'tg', type: 'tgUsername', label: 'fields.tgUsername' }];
export const PRODUCT: RecipientProduct = {
  id: 'p1',
  isActive: true,
  deliveryType: 'TG_USERNAME',
  inputSchema: TG_FORM,
};
export const TOKEN = 'T'.repeat(43);
export const FOUND = {
  status: 'FOUND',
  providerRef: 'fragment-ref-1',
  displayName: 'Aziz',
} as const satisfies RecipientCheckResult;

interface Setup {
  readonly service: RecipientsService;
  readonly calls: string[];
  readonly check: jest.Mock<Promise<RecipientCheckResult>, [RecipientCheckRequest]>;
  readonly issue: jest.Mock;
  readonly hit: jest.Mock;
  readonly release: jest.Mock;
}

export function setup(
  options: {
    product?: RecipientProduct | null;
    result?: RecipientCheckResult;
    count?: number;
    /** Checks of a game this minute, and this hour. */
    gameCount?: number;
    gameHourCount?: number;
    busySec?: number;
  } = {},
): Setup {
  const calls: string[] = [];
  const hit = jest.fn((key: string) => {
    const [name, count] = key.startsWith('rl:rcpt:game-h:')
      ? ['game-hour-limit', options.gameHourCount]
      : key.startsWith('rl:rcpt:game:')
        ? ['game-limit', options.gameCount]
        : ['limit', options.count];
    calls.push(name);
    return Promise.resolve({ count: count ?? 1, ttlSec: 42 });
  });
  const findProduct = jest.fn(() => {
    calls.push('product');
    return Promise.resolve(options.product === undefined ? PRODUCT : options.product);
  });
  const check = jest.fn((_request: RecipientCheckRequest) => {
    calls.push('check');
    return Promise.resolve(options.result ?? FOUND);
  });
  const issue = jest.fn(() => {
    calls.push('token');
    return Promise.resolve(TOKEN);
  });
  const release = jest.fn(() => {
    calls.push('release');
    return Promise.resolve();
  });
  const acquire = jest.fn(() => {
    calls.push('slot');
    return Promise.resolve(
      options.busySec === undefined ? { release } : { retryAfterSec: options.busySec },
    );
  });
  const service = new RecipientsService(
    { findProduct } as unknown as RecipientsRepository,
    { check } as unknown as RecipientCheckClient,
    { issue } as unknown as RecipientTokenStore,
    { hit } as unknown as FixedWindowCounter,
    { acquire } as unknown as RecipientCheckGate,
  );
  return { service, calls, check, issue, hit, release };
}

export async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected an AppError');
}

export const body = (username: string) => ({ productId: 'p1', input: { username } });
