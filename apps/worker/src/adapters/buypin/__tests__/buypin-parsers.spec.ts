import games from '../__fixtures__/public-games.json';
import products from '../__fixtures__/public-products.json';
import { BUYPIN_GAMES, buypinGameNeedsZone, isBuypinGame } from '../buypin-games';
import {
  MAX_PRODUCTS,
  parseAccount,
  parsePrices,
  priceLabelOf,
  usdToMicro,
} from '../buypin-parsers';
import { formatBuypinSku, parseBuypinSku } from '../buypin-sku';
import { meAnswer } from './buypin-fakes';

// Fixtures: real public answers of 2026-12-15 (no key, image links removed).

describe('the game allowlist', () => {
  it('matches the recorded public answers, the zone included', () => {
    expect([...BUYPIN_GAMES].sort()).toEqual(Object.keys(games.games).sort());
    for (const [key, answer] of Object.entries(games.games)) {
      if (!isBuypinGame(key)) throw new Error(key);
      expect(answer.data.key).toBe(key);
      expect([key, buypinGameNeedsZone(key)]).toEqual([key, answer.data.supports_second_id]);
    }
    for (const key of ['telegram-stars', 'steam', 'constructor', '__proto__', '']) {
      expect(isBuypinGame(key)).toBe(false);
    }
  });
});

describe('supplier codes', () => {
  it('every recorded product id makes a code that reads back', () => {
    for (const [game, answer] of Object.entries(products.products)) {
      if (!isBuypinGame(game)) throw new Error(game);
      for (const { id } of answer.data) {
        const code = formatBuypinSku({ game, productId: id });
        expect(code).toBe(`${game}/${id}`);
        expect(code.length).toBeLessThanOrEqual(128);
        expect(parseBuypinSku(code)).toEqual({ game, productId: id });
      }
    }
  });

  it.each([
    null,
    undefined,
    '',
    'oxide',
    'oxide/',
    '/60uc',
    'steam/60',
    'oxide/../me',
    'oxide/a/b',
    'oxide/60?x=1',
    'oxide/60%2F',
    'oxide/60\n',
    ' oxide/60',
    '../orders',
    `oxide/${'a'.repeat(81)}`,
  ])('%j is no code', (code) => {
    expect(parseBuypinSku(code)).toBeNull();
  });

  it('a product id with a slash cannot be written', () => {
    expect(() => formatBuypinSku({ game: 'oxide', productId: 'a/../b' })).toThrow(RangeError);
  });
});

describe('usdToMicro: no float arithmetic, nothing guessed', () => {
  it.each([
    ['2.656', 2_656_000n],
    ['0.907', 907_000n],
    [0.907, 907_000n],
    [100.5, 100_500_000n],
    [0.1, 100_000n],
    ['7', 7_000_000n],
    ['0.000001', 1n],
    ['1.2300000000', 1_230_000n],
    ['0.000', 0n],
  ])('%p is %p', (value, micro) => {
    expect(usdToMicro(value)).toBe(micro);
  });

  const refused: readonly unknown[] = [
    ...['', ' 1', '1,5', '1.', '.5', '01', '-1', '+1', '1e3', '0x10', 'NaN', '1.0000001'],
    ...[1e-7, 1e21, NaN, Infinity, -1, null, undefined, true, {}, ['1'], 1n],
  ];
  it('anything else is refused', () => {
    expect(refused.filter((value) => usdToMicro(value) !== null)).toEqual([]);
  });

  it('float noise of a balance is cut off, never rounded up', () => {
    expect(String(0.1 + 0.2)).toBe('0.30000000000000004');
    expect(usdToMicro(0.1 + 0.2)).toBeNull();
    expect(usdToMicro(0.1 + 0.2, 'drop')).toBe(300_000n);
    expect(usdToMicro(9.999999999999998, 'drop')).toBe(9_999_999n);
  });
});

const withCurrency = (currency: string) => {
  const answer = meAnswer();
  return { ...answer, data: { ...answer.data, wallet: { balance: 5, currency } } };
};

describe('parseAccount', () => {
  it('reads the balance and both plans, and nothing personal', () => {
    expect(parseAccount(meAnswer())).toEqual({
      balanceMicroUsdt: 100_500_000n,
      reseller: { active: true, expiresAt: new Date('2026-12-31T23:59:59Z') },
      validation: { active: true, expiresAt: new Date('2026-12-31T23:59:59Z') },
    });
  });

  it('a string balance, a debt, a plan without an end, a flag without a plan', () => {
    expect(parseAccount(meAnswer({ balance: '12.34' })).balanceMicroUsdt).toBe(12_340_000n);
    for (const balance of [-3.5, -1e-7, 0, 1e-7, 0.00000099, '0.0000001']) {
      expect(parseAccount(meAnswer({ balance })).balanceMicroUsdt).toBe(0n);
    }
    expect(parseAccount(meAnswer({ balance: 0.000001 })).balanceMicroUsdt).toBe(1n);
    expect(parseAccount(withCurrency('USD')).balanceMicroUsdt).toBe(5_000_000n);
    const shop = { tariff: { expires_at: null }, validation_tariff: null };
    const account = parseAccount(meAnswer({ shop }));
    expect(account.reseller).toEqual({ active: true, expiresAt: null });
    expect(account.validation).toEqual({ active: false, expiresAt: null });
  });

  it.each<readonly [string, unknown]>([
    ['nothing', undefined],
    ['text', 'text'],
    ['an empty object', {}],
    ['success: false', { ...meAnswer(), success: false }],
    ['a worded balance', meAnswer({ balance: 'a lot' })],
    ['an exponent balance', meAnswer({ balance: 1e21 })],
    ['a worded exponent', meAnswer({ balance: '1e-7' })],
    ['another currency', withCurrency('UZS')],
    ['another currency beside data', { ...meAnswer(), currency: 'EUR' }],
    ['a null balance', meAnswer({ balance: null })],
    ['a worded flag', meAnswer({ shop: { has_active_tariff: 'yes' } })],
    ['a worded end date', meAnswer({ shop: { tariff: { expires_at: 'soon' } } })],
  ])('%s is an error, never a guess', (_name, body) => {
    expect(() => parseAccount(body)).toThrow('SHAPE');
  });
});

describe('parsePrices', () => {
  const row = { id: 'p1', name: 'Pack', price: '1.25', is_active: true };
  const priceOf = (patch: object) =>
    parsePrices({ success: true, data: [{ ...row, ...patch }] }).get('p1');

  it('the recorded lists: manual and inactive packs have no price, the rest do', () => {
    const uc = parsePrices(products.products['pubg-mobile-buykos-v2']);
    expect(Object.fromEntries(uc)).toEqual({
      '1800uc': 22_660_000n,
      '325uc': 4_532_000n,
      '60uc': 907_000n,
      '660uc': 9_167_000n,
    });
    const counts = Object.entries(products.products).map(([key, v]) => [key, parsePrices(v).size]);
    expect(Object.fromEntries(counts)).toEqual({
      'arena-breakout': 8,
      'blood-strike': 11,
      'delta-force': 12,
      'free-fire-cis-new': 15,
      'honor-of-kings': 10,
      'magic-chess': 19,
      'mobile-legends-global': 16,
      oxide: 11,
      'pubg-mobile-buykos-v2': 4,
      'pubg-mobile-r2': 11,
      'standoff2-buydon': 4,
    });
  });

  it('a JSON number price reads the same as its string', () => {
    expect(priceOf({})).toBe(1_250_000n);
    expect(priceOf({ price: 1.25 })).toBe(1_250_000n);
  });

  it.each([
    [{ fulfillment: 'manual' }],
    [{ fulfillment: 'something-new' }],
    [{ is_active: false }],
    [{ is_active: 1 }],
    [{ is_active: undefined }],
    [{ stock: 0 }],
    [{ price: '0.000' }],
    [{ price: '-1' }],
    [{ price: '1.2345678' }],
    [{ price: null }],
    [{ currency: 'UZS' }],
  ])('%j has no price', (patch) => {
    expect(priceOf(patch)).toBeUndefined();
  });

  it('a list in another currency is refused whole', () => {
    const list = { success: true, data: [row] };
    expect(parsePrices({ ...list, currency: 'USD' }).size).toBe(1);
    expect(() => parsePrices({ ...list, currency: 'EUR' })).toThrow('SHAPE');
  });

  describe('a price without a currency (audit L-6)', () => {
    const list = (patch: object, ...rows: object[]) => ({ success: true, data: rows, ...patch });

    it('the documented and recorded shape is USD in words: it passes', () => {
      const all = { ...row, image: null, stock: 3 };
      expect(parsePrices(list({}, all)).size).toBe(1);
      for (const answer of Object.values(products.products)) {
        expect(priceLabelOf(answer)).toEqual({ currency: 'DOCUMENTED_SHAPE', unknownFields: [] });
      }
    });

    it.each<readonly [string, object, readonly string[]]>([
      ['a row with a field nobody knows', list({}, { ...row, price_uzs: 1 }), ['price_uzs']],
      ['a list with one', list({ rate: 12_800 }, row), ['rate']],
      ['a currency that says nothing', list({}, { ...row, currency: null }), ['currency']],
      ['a field whose name is no name', list({}, { ...row, 'цена 5': 1 }), ['?']],
    ])('%s: no price, and the fields are named', (_name, json, fields) => {
      const told = jest.fn();
      expect(parsePrices(json, told).size).toBe(0);
      expect(told.mock.calls).toEqual([[fields]]);
      expect(priceLabelOf(json)).toEqual({ currency: 'MISSING', unknownFields: fields });
    });

    it('with the USD label, on the list or on the row, other fields do not matter', () => {
      const odd = { ...row, discount: 5 };
      const told = jest.fn();
      const [labelled, rows] = [
        list({ currency: 'USD' }, odd),
        list({}, { ...odd, currency: 'USD' }),
      ];
      for (const json of [labelled, rows]) expect(parsePrices(json, told).size).toBe(1);
      expect(told).not.toHaveBeenCalled();
      expect([labelled, rows].map((json) => priceLabelOf(json).currency)).toEqual(['LIST', 'ROWS']);
    });

    it('one such row costs only its own pack', () => {
      const told = jest.fn();
      const json = list({}, { ...row, vip: true }, { ...row, id: 'p2' });
      expect([...parsePrices(json, told).keys()]).toEqual(['p2']);
      expect(told).toHaveBeenCalledTimes(1);
    });
  });

  it('a list longer than any we know is refused whole', () => {
    const data = (length: number) =>
      Array.from({ length }, (_, i) => ({ ...row, id: `p${String(i)}` }));
    expect(parsePrices({ success: true, data: data(MAX_PRODUCTS) }).size).toBe(MAX_PRODUCTS);
    expect(() => parsePrices({ success: true, data: data(MAX_PRODUCTS + 1) })).toThrow('SHAPE');
  });

  it('a broken row or a repeated id costs only that pack; a broken list is an error', () => {
    const data = [null, 7, row, { ...row, id: 'p2' }, { ...row, price: '9' }, { ...row }];
    expect(Object.fromEntries(parsePrices({ success: true, data }))).toEqual({ p2: 1_250_000n });
    for (const body of [{ success: false, data: [] }, { success: true }, [], undefined]) {
      expect(() => parsePrices(body)).toThrow('SHAPE');
    }
  });
});
