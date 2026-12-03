import { cardRow } from './payments.fixtures';
import { BODY, row, setup } from './topup-intents.service.fixtures';

// Owner, 2026-12-02: Telegram blocks bots whose Mini App shows card numbers. The audience comes
// from the verified session channel; a Mini App ('tg') session never gets the card.
describe('TopupIntentsService card audience (Mini App gets card: null)', () => {
  const PAN = cardRow().pan;

  it('create and its replay: web gets the card, tg gets null with the same pay link shape', async () => {
    const web = setup();
    expect((await web.service.create('u1', 'key-00000001', BODY, 'web')).card?.number).toBe(PAN);

    const tg = setup();
    const created = await tg.service.create('u1', 'key-00000001', BODY, 'tg');
    expect(created.card).toBeNull();
    expect(created.redirectUrl).toContain('/pay/intent_1');
    expect(JSON.stringify(created)).not.toContain(PAN);

    tg.repo.findByKey.mockResolvedValueOnce(row());
    const replay = await tg.service.create('u1', 'key-00000001', BODY, 'tg');
    expect(replay.card).toBeNull();
    expect(JSON.stringify(replay)).not.toContain(PAN);
  });

  it('get and list: tg gets null even while PENDING, web keeps the card', async () => {
    const { service } = setup();
    expect((await service.get('u1', 'intent_1', 'web')).card?.number).toBe(PAN);
    const one = await service.get('u1', 'intent_1', 'tg');
    expect(one).toMatchObject({ status: 'PENDING', card: null });
    const list = await service.list('u1', { limit: 20 }, 'tg');
    expect(list).toEqual([one]);
    expect(JSON.stringify([one, list])).not.toContain(PAN);
  });
});
