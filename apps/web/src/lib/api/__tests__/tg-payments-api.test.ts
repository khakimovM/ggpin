import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_IDEMPOTENCY_KEY } from './helpers';
import { INTENT_ID, intent, intentCreated } from './payment-fixtures';

// The Mini App's top-up API functions (owner, 2026-12-02, D-84): Telegram blocks bots whose Mini
// App shows card numbers, so the API answers a Mini App session with `card: null` in every status.
// The Mini App accepts exactly that and refuses any answer that carries a card (fail closed);
// the web store's functions keep requiring the card while PENDING.

const ok = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify({ success: true, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function answerWith(body: () => Response): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(body())),
  );
}

const BODY = { provider: 'P2P_CARD', amountTiyin: '2000000', purpose: 'TOPUP' } as const;

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Mini App intent reads (getTopupIntentStatus, listTopupIntentStatuses)', () => {
  it('accept card null even while PENDING and return the value without a card key', async () => {
    const { card: _card, ...expected } = intent('PENDING');
    const tgPending = { ...expected, card: null };
    const { getTopupIntentStatus, listTopupIntentStatuses } = await import('../payments');
    answerWith(() => ok(tgPending));
    const one = await getTopupIntentStatus(INTENT_ID);
    expect(one).toEqual(expected);
    expect(one).not.toHaveProperty('card');
    answerWith(() => ok([tgPending]));
    await expect(listTopupIntentStatuses({ status: 'PENDING', limit: 1 })).resolves.toEqual([
      expected,
    ]);
  });

  it('refuse an answer that carries a card (fail closed), for one request and in a list', async () => {
    const pending = intent('PENDING');
    expect(pending.card).not.toBeNull();
    const { getTopupIntentStatus, listTopupIntentStatuses } = await import('../payments');
    answerWith(() => ok(pending));
    await expect(getTopupIntentStatus(INTENT_ID)).rejects.toBeDefined();
    answerWith(() => ok([pending]));
    await expect(listTopupIntentStatuses()).rejects.toBeDefined();
  });

  it('keep the rest of the contract: a PAID answer without its paid fields is refused', async () => {
    const { getTopupIntentStatus } = await import('../payments');
    answerWith(() => ok({ ...intent('PENDING'), status: 'PAID', card: null }));
    await expect(getTopupIntentStatus(INTENT_ID)).rejects.toBeDefined();
  });
});

describe('createTgTopupIntent', () => {
  it('accepts the Mini App 201 (card null) and returns it without a card key', async () => {
    const { card: _card, ...rest } = intentCreated('uz');
    const { createTgTopupIntent } = await import('../payments');
    answerWith(() => ok({ ...rest, card: null }, 201));
    const created = await createTgTopupIntent(BODY, TEST_IDEMPOTENCY_KEY);
    expect(created).toEqual(rest);
    expect(created).not.toHaveProperty('card');
  });

  it('refuses a 201 that carries a card (fail closed)', async () => {
    const { createTgTopupIntent } = await import('../payments');
    answerWith(() => ok(intentCreated('uz'), 201));
    await expect(createTgTopupIntent(BODY, TEST_IDEMPOTENCY_KEY)).rejects.toBeDefined();
  });
});

describe('the web store keeps requiring the card while PENDING', () => {
  it('getTopupIntent and createTopupIntent refuse card null', async () => {
    const { getTopupIntent, createTopupIntent } = await import('../payments');
    answerWith(() => ok({ ...intent('PENDING'), card: null }));
    await expect(getTopupIntent(INTENT_ID)).rejects.toBeDefined();
    answerWith(() => ok({ ...intentCreated('uz'), card: null }, 201));
    await expect(createTopupIntent(BODY, TEST_IDEMPOTENCY_KEY)).rejects.toBeDefined();
  });
});
