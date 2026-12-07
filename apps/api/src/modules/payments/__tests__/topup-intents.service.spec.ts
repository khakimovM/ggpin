import { IntentInsertRace } from '../card-pool.service';
import { topupRequestHash } from '../topup-intents.service';
import { BODY, NOW, codeOf, row, setup } from './topup-intents.service.fixtures';

describe('TopupIntentsService.create', () => {
  it('checks in the contract order: pending -> reservations -> amount -> heartbeat -> card', async () => {
    const { service, calls } = setup();
    const created = await service.create('u1', 'key-00000001', BODY, 'web');
    expect(calls).toEqual([
      'expire:user',
      'pending',
      'reservations',
      'amount',
      'heartbeat',
      'allocate',
      'reservedCheck',
    ]);
    expect(created.redirectUrl).toMatch(/\/pay\/intent_1\?locale=uz#t=[A-Za-z0-9_-]{43}$/);
  });

  it('the same body hashes the same with or without key order, a different bank does not', () => {
    expect(
      topupRequestHash({ purpose: 'TOPUP', amountTiyin: '2000000', provider: 'P2P_CARD' }),
    ).toBe(topupRequestHash(BODY));
    expect(topupRequestHash({ ...BODY, bank: 'HUMO' })).not.toBe(topupRequestHash(BODY));
  });

  it('after the INSERT the card is checked for the reserved share (D-42 (1)), with its id and the same now', async () => {
    const { service, reservedAlert } = setup();
    await service.create('u1', 'key-00000001', BODY, 'web');
    expect(reservedAlert.checkAfterCreate).toHaveBeenCalledWith('card_a', NOW);
  });

  it('a listener without heartbeat answers 503 and allocates nothing', async () => {
    const { service, bankFeed, cards } = setup();
    bankFeed.isAlive.mockResolvedValueOnce(false);
    expect((await codeOf(service.create('u1', 'key-00000001', BODY, 'web'))).code).toBe(
      'PAYMENT_METHOD_UNAVAILABLE',
    );
    expect(cards.allocate).not.toHaveBeenCalled();
  });

  it('idempotent replay: same body -> same intent, NEW token (hash rotated), no new allocation', async () => {
    const { service, repo, cards } = setup();
    repo.findByKey.mockResolvedValueOnce(row());
    const replay = await service.create('u1', 'key-00000001', BODY, 'web');
    expect(replay.intentId).toBe('intent_1');
    expect(repo.rotateToken).toHaveBeenCalledTimes(1);
    expect(cards.allocate).not.toHaveBeenCalled();
  });

  it('idempotent replay: another body -> 409 IDEMPOTENCY_CONFLICT with the intent id, token untouched', async () => {
    const { service, repo } = setup();
    repo.findByKey.mockResolvedValueOnce(row());
    const result = await codeOf(
      service.create('u1', 'key-00000001', { ...BODY, amountTiyin: '3000000' }, 'web'),
    );
    expect(result).toEqual({ code: 'IDEMPOTENCY_CONFLICT', details: { intentId: 'intent_1' } });
    expect(repo.rotateToken).not.toHaveBeenCalled();
  });

  it('idempotent replay of an intent no longer PENDING and unexpired -> 409 with the intent id', async () => {
    const { service, repo } = setup();
    repo.findByKey.mockResolvedValueOnce(row({ status: 'PAID' }));
    repo.rotateToken.mockResolvedValueOnce(false);
    expect(await codeOf(service.create('u1', 'key-00000001', BODY, 'web'))).toEqual({
      code: 'IDEMPOTENCY_CONFLICT',
      details: { intentId: 'intent_1' },
    });
  });

  it('a PENDING request -> 409 TOPUP_ALREADY_PENDING; overdue ones of the user are expired first', async () => {
    const { service, repo } = setup();
    repo.findPending.mockResolvedValueOnce(
      row({ id: 'intent_old', idempotencyKey: 'key-other-01' }),
    );
    expect(await codeOf(service.create('u1', 'key-00000002', BODY, 'web'))).toEqual({
      code: 'TOPUP_ALREADY_PENDING',
      details: { intentId: 'intent_old' },
    });
    expect(repo.expireOverdue).toHaveBeenCalledWith(NOW, { userId: 'u1' });
    const [expired] = repo.expireOverdue.mock.invocationCallOrder;
    const [readPending] = repo.findPending.mock.invocationCallOrder;
    expect(expired).toBeLessThan(readPending ?? 0);
  });

  it('losing the insert race on the same key answers as the replay; on the pending unique as 409', async () => {
    const { service, repo, cards } = setup();
    cards.allocate.mockRejectedValueOnce(new IntentInsertRace('IDEMPOTENCY_KEY'));
    repo.findByKey.mockResolvedValueOnce(null).mockResolvedValueOnce(row());
    expect((await service.create('u1', 'key-00000001', BODY, 'web')).intentId).toBe('intent_1');

    cards.allocate.mockRejectedValueOnce(new IntentInsertRace('USER_PENDING'));
    repo.findPending
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(row({ id: 'intent_winner', idempotencyKey: 'key-other-01' }));
    expect(await codeOf(service.create('u1', 'key-00000004', BODY, 'web'))).toEqual({
      code: 'TOPUP_ALREADY_PENDING',
      details: { intentId: 'intent_winner' },
    });
  });

  it('a PENDING twin with THIS key that committed first is answered as its replay, not 409', async () => {
    const { service, repo, cards } = setup();
    repo.findPending.mockResolvedValueOnce(row({ idempotencyKey: 'key-00000001' }));
    cards.allocate.mockRejectedValueOnce(new IntentInsertRace('IDEMPOTENCY_KEY'));
    repo.findByKey.mockResolvedValueOnce(null).mockResolvedValueOnce(row());
    expect((await service.create('u1', 'key-00000001', BODY, 'web')).intentId).toBe('intent_1');
    expect(cards.allocate).toHaveBeenCalledTimes(1);
  });

  it('a lost per-user race whose winner is already gone is tried once more, then 503 (never 500)', async () => {
    const { service, cards } = setup();
    cards.allocate.mockRejectedValue(new IntentInsertRace('USER_PENDING'));
    expect((await codeOf(service.create('u1', 'key-00000005', BODY, 'web'))).code).toBe(
      'PAYMENT_METHOD_UNAVAILABLE',
    );
    expect(cards.allocate).toHaveBeenCalledTimes(2);

    const once = setup();
    once.cards.allocate.mockRejectedValueOnce(new IntentInsertRace('USER_PENDING'));
    expect((await once.service.create('u1', 'key-00000006', BODY, 'web')).intentId).toBe(
      'intent_1',
    );
    expect(once.cards.allocate).toHaveBeenCalledTimes(2);
  });
});

describe('TopupIntentsService session routes expire overdue requests first (M1)', () => {
  it('get and list run the one expiry, then read', async () => {
    const { service, repo, calls } = setup();
    await service.get('u1', 'intent_1', 'web');
    expect(repo.expireOverdue).toHaveBeenLastCalledWith(NOW, { userId: 'u1', id: 'intent_1' });
    await service.list('u1', { limit: 20 }, 'web');
    expect(repo.expireOverdue).toHaveBeenLastCalledWith(NOW, { userId: 'u1' });
    expect(calls).toEqual(['expire:intent', 'expire:user']);
  });

  it('cancel expires first and cancels only before the deadline; a refused cancel is 404', async () => {
    const { service, repo, calls } = setup();
    expect(await service.cancel('u1', 'intent_1')).toEqual({
      intentId: 'intent_1',
      status: 'CANCELLED',
    });
    expect(calls).toEqual(['expire:intent', 'cancel']);
    expect(repo.cancel).toHaveBeenCalledWith('u1', 'intent_1', NOW);
    repo.cancel.mockResolvedValueOnce(false);
    expect((await codeOf(service.cancel('u1', 'intent_1'))).code).toBe('NOT_FOUND');
  });

  it('a pay-link rotation expires first; an overdue request gets no new link', async () => {
    const { service, repo } = setup();
    repo.rotateToken.mockResolvedValueOnce(false);
    expect((await codeOf(service.rotatePayLink('u1', 'intent_1'))).code).toBe('NOT_FOUND');
    expect(repo.expireOverdue).toHaveBeenCalledWith(NOW, { userId: 'u1', id: 'intent_1' });
  });
});
