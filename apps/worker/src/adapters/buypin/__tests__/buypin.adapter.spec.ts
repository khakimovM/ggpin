import { Logger } from '@nestjs/common';
import { AdapterTransientError } from '../../fulfillment-adapter';
import { SupplierNotAskedError } from '../../supplier-orders';
import { CREATED, REFUSAL, listAnswer, row, statusAnswer } from '../__fixtures__/orders';
import { LIST, PACK, REF, context, setup, signal } from './buypin-adapter.fixtures';
import { bodyOf, json, type Reply } from './buypin-fakes';

const prepared = {
  adapter: 'BUYPIN',
  costCurrency: 'USDT' as const,
  costMinor: 929_970n,
  request: {},
  externalRef: REF,
};

beforeEach(() => void jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

describe('prepare', () => {
  it('the price now, with the surcharge rounded up; nothing is bought', async () => {
    const { adapter, seen } = setup(json(LIST));
    expect(await adapter.prepare(context({}))).toEqual({
      status: 'READY',
      prepared: {
        adapter: 'BUYPIN',
        costCurrency: 'USDT',
        // 900000 x 1.0333 = 929970
        costMinor: 929_970n,
        request: {
          game: 'pubg-mobile-buykos-v2',
          productId: '60uc',
          priceMicroUsdt: '900000',
          costMicroUsdt: '929970',
        },
        externalRef: REF,
      },
    });
    expect(seen.map(({ init }) => init.method)).toEqual(['GET']);
  });

  it.each<readonly [string, Parameters<typeof context>[0], string]>([
    ['no code of BuyPin', { code: 'sim/86' }, 'REFUSED'],
    ['a form that is not a player', { fields: { username: 'ali' } }, 'REFUSED'],
    ['a zone in a game without zones', { fields: { playerId: '1', zone: '2' } }, 'REFUSED'],
    ['a pack that is not listed', { code: 'pubg-mobile-buykos-v2/9uc' }, 'REFUSED'],
    ['no confirmed handle', { ref: null }, 'RECIPIENT_GONE'],
    ['the handle of another player', { ref: 'pubg-mobile/512345679' }, 'RECIPIENT_CHANGED'],
  ])('%s: %s', async (_name, over, status) => {
    expect(await setup(json(LIST)).adapter.prepare(context(over))).toMatchObject({ status });
  });

  it('a player found through the other PUBG list is the same player', async () => {
    const other = context({ code: 'pubg-mobile-r2/60uc' });
    expect(await setup(json(LIST)).adapter.prepare(other)).toMatchObject({ status: 'READY' });
  });

  it('an outage or no request token: the job tries again', async () => {
    await expect(setup(json('', 503)).adapter.prepare(context({}))).rejects.toThrow(
      AdapterTransientError,
    );
    const { adapter, limiter } = setup(() => {
      for (let i = 0; i < 20; i += 1) limiter.take('ORDER');
      return json(LIST);
    });
    const call = { signal: AbortSignal.timeout(50) };
    await expect(adapter.prepare(context({}), call)).rejects.toThrow('no request token');
  });
});

describe('the balance is looked at before anything is committed', () => {
  it('not enough for the purchase: an outage for the job (held, released), and no token is used', async () => {
    const { adapter, covers, limiter } = setup(json(LIST));
    covers.mockResolvedValueOnce(false);
    const waitFor = jest.spyOn(limiter, 'waitFor');
    await expect(adapter.prepare(context({}))).rejects.toThrow(
      new AdapterTransientError('buypin: the balance does not cover the purchase'),
    );
    // With the surcharge: never less than what BuyPin takes.
    expect(covers.mock.calls).toEqual([[929_970n]]);
    // One token for the price, none for a purchase.
    expect(waitFor).toHaveBeenCalledTimes(1);
  });

  it('affords: what is known now', () => {
    const { adapter } = setup();
    expect([adapter.affords(5n), adapter.affords(6n)]).toEqual([true, false]);
  });
});

describe('send', () => {
  it('SENT with the id of the answer', async () => {
    const { adapter, seen, ended, buying } = setup(json(CREATED, 201));
    expect(await adapter.send(context({}), prepared)).toEqual({
      status: 'SENT',
      externalRef: REF,
      supplierOrderId: 'S1-8F2KQ7',
    });
    expect(await Promise.all(seen.map(bodyOf))).toEqual([
      '{"product_id":"60uc","user_id":"512345678"}',
    ]);
    expect(buying.mock.calls).toEqual([[929_970n, 'cm9user']]);
    expect(ended.mock.calls).toEqual([[{ kind: 'CREATED', orderId: 'S1-8F2KQ7' }]]);
  });

  it('a refusal: NOT_SENT with a proof the core never refunds by; the account watch hears of it', async () => {
    const { adapter, ended } = setup(json({ ...REFUSAL, message: 'player 512345678 Ali' }, 422));
    const result = await adapter.send(context({}), prepared);
    expect(result).toMatchObject({
      status: 'NOT_SENT',
      detail: 'REFUSED',
      proof: { kind: 'MANUAL' },
    });
    expect(JSON.stringify(result)).not.toMatch(/512345678|Ali/);
    expect(ended.mock.calls).toEqual([[{ kind: 'REFUSED', code: 'REFUSED' }]]);
  });

  it('no clear answer: UNKNOWN with a fixed code', async () => {
    const { adapter } = setup(json({ ...REFUSAL, message: 'player 512345678' }, 500));
    expect(await adapter.send(context({}), prepared)).toEqual({
      status: 'UNKNOWN',
      detail: 'SERVER',
    });
  });

  it('what was prepared for another order is not sent', async () => {
    const { adapter, seen } = setup(json(CREATED, 201));
    const result = await adapter.send(context({}), { ...prepared, externalRef: 'buypin-other' });
    expect(result).toMatchObject({ status: 'NOT_SENT', detail: 'BAD_CALL' });
    expect(seen).toEqual([]);
  });
});

describe('confirm', () => {
  const ask = (reply: Reply) =>
    setup(reply).adapter.confirm(context({}), REF, {
      supplierOrderId: 'S1-ASKED',
      signal: signal(),
    });

  it.each([
    ['completed', { status: 'DELIVERED', response: { state: 'COMPLETED' } }],
    [
      'failed',
      { status: 'NOT_DELIVERED', supplierStatus: 'FAILED', response: { state: 'FAILED' } },
    ],
    [
      'refunded',
      { status: 'NOT_DELIVERED', supplierStatus: 'REFUNDED', response: { state: 'REFUNDED' } },
    ],
    ['something new', { status: 'PENDING' }],
  ])('%s, always with the id the ANSWER carries', async (status, expected) => {
    const result = await ask(json(statusAnswer(status, 'S1-ANSWERED')));
    expect(result).toEqual({ ...expected, supplierOrderId: 'S1-ANSWERED' });
  });

  it('an unknown shape is UNKNOWN; a failed read is a throw (asked again)', async () => {
    expect(await ask(json({ success: true, data: {} }))).toEqual({
      status: 'UNKNOWN',
      detail: 'SHAPE',
    });
    await expect(ask(json(REFUSAL, 404))).rejects.toThrow('NOT_FOUND');
    await expect(ask(json('', 503))).rejects.toThrow('SERVER');
  });
});

it('lookup: the candidates, or UNAVAILABLE when the list was not read to its end', async () => {
  const query = {
    context: context({}),
    sentAfter: new Date('2026-12-16T10:00:00Z'),
    sentBefore: new Date('2026-12-16T10:02:00Z'),
    known: [],
    signal: signal(),
  };
  expect(await setup(json(listAnswer([row()]))).adapter.lookup(query)).toEqual({
    status: 'FOUND',
    supplierOrderIds: ['S1-8F2KQ7'],
  });
  for (const reply of [json({ success: true, data: [] }), json('', 500), json('', 429)]) {
    expect(await setup(reply).adapter.lookup(query)).toEqual({ status: 'UNAVAILABLE' });
  }
});

it('lookup: an order of ours shown as something else makes the list unreadable', async () => {
  const query = (supplierSku: string) => ({
    context: context({}),
    sentAfter: new Date('2026-12-16T10:00:00Z'),
    sentBefore: new Date('2026-12-16T10:02:00Z'),
    known: [
      {
        supplierOrderId: 'S1-OURS',
        supplierSku,
        fields: { playerId: '777', displayName: 'Vali' },
        sentAt: new Date('2026-12-16T10:00:00Z'),
      },
    ],
    signal: signal(),
  });
  const list = json(listAnswer([row({ order_id: 'S1-OURS', game_user_id: '777' })]));
  expect(await setup(list).adapter.lookup(query(PACK))).toMatchObject({ status: 'FOUND' });
  expect(await setup(list).adapter.lookup(query('pubg-mobile-r2/325uc'))).toEqual({
    status: 'UNAVAILABLE',
  });
});

it('our own empty budget is "not asked", not an outage', async () => {
  const { adapter, limiter, seen } = setup(json(statusAnswer('completed')));
  limiter.pause('ORDER', 30);
  const call = { supplierOrderId: 'S1-ASKED', signal: signal() };
  await expect(adapter.confirm(context({}), REF, call)).rejects.toThrow(SupplierNotAskedError);
  const at = new Date('2026-12-16T10:00:00Z');
  const query = {
    context: context({}),
    sentAfter: at,
    sentBefore: at,
    known: [],
    signal: signal(),
  };
  await expect(adapter.lookup(query)).rejects.toThrow(SupplierNotAskedError);
  expect(seen).toEqual([]);
});

it('quote reads only', async () => {
  const { adapter, seen } = setup(json(LIST));
  const quoted = await adapter.quote(
    { id: 'p', slug: 'x' },
    { id: 's', quantity: 1, supplierSku: PACK },
  );
  expect(quoted).toEqual({ currency: 'USDT', costMinor: 929_970n });
  expect(seen).toHaveLength(1);
});
