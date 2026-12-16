import products from '../../adapters/buypin/__fixtures__/public-products.json';
import { TEST_KEY, fakeBuypin, json, meAnswer } from '../../adapters/buypin/__tests__/buypin-fakes';
import type { BuypinFetch } from '../../adapters/buypin/buypin-http';
import { parseRecordArgs, recordBuypin } from '../buypin-record-flow';
import { shapeOf } from '../buypin-shape';

const PLAYER = '5123456789';
const ORDER = {
  order_id: 'S1-8F2KQ7',
  status: 'completed',
  game_user_id: PLAYER,
  pin_code: 'ABCD-1234-EFGH',
  total_amount: 1.42,
};
const OUT = ['--out', 'recordings/buypin-record-1.json'];
const ARGV = [...OUT, '--game', 'oxide', '--player', PLAYER];
const NICK = { success: true, message: 'Hi Nick1', data: { username: 'Nick1' } };

function buypinNet(check: unknown = NICK, products_: unknown = products.products.oxide) {
  const seen: string[] = [];
  const answerOf = (path: string): unknown => {
    if (path === '/me') return meAnswer({ balance: 777.125 });
    if (path.startsWith('/orders')) return { success: true, data: [ORDER] };
    return path.endsWith('/validate-player') ? check : products_;
  };
  const fetch: BuypinFetch = (url, init) => {
    const path = url.replace('https://buypin.net/api/v1', '');
    seen.push(`${init.method ?? ''} ${path}`);
    return Promise.resolve(json(answerOf(path)));
  };
  return { fetch, seen };
}

async function run(
  fetch: BuypinFetch,
  argv: readonly string[] = ARGV,
  env: Record<string, string> = { BUYPIN_API_KEY: TEST_KEY },
  readSecret?: (path: string) => string,
) {
  const files: string[] = [];
  const lines: string[] = [];
  const code = await recordBuypin({
    env,
    argv,
    execArgv: [],
    readSecret,
    fetch,
    writeFile: (_path, text) => void files.push(text),
    print: (line) => void lines.push(line),
    pause: () => Promise.resolve(),
  });
  return { code, files, lines: lines.join('\n') };
}

describe('buypin:record', () => {
  it('only reads: no order or status call', async () => {
    const { fetch, seen } = buypinNet();
    expect((await run(fetch)).code).toBe(0);
    const allowed =
      /^(GET \/me|GET \/orders\?per_page=5|GET \/games\/[a-z0-9-]+\/products|POST \/games\/oxide\/validate-player)$/;
    expect(seen.filter((line) => !allowed.test(line))).toEqual([]);
    // /me, 11 price lists, one player, the orders.
    expect(seen).toHaveLength(14);
  });

  it('writes shapes: no key, balance, name, email, player, order id or code', async () => {
    const { files, lines } = await run(buypinNet().fetch);
    const text = files.join('');
    const secrets = [TEST_KEY, '777.125', 'John', 'example.com', PLAYER, 'Nick1'];
    // The slug names our plan, "5.244" is a price under our key.
    for (const secret of [...secrets, 'S1-8F2KQ7', 'ABCD-1234', '1.42', '"reseller"', '5.244']) {
      expect(text).not.toContain(secret);
      expect(lines).not.toContain(secret);
    }
    // What the next slice needs is there.
    expect(text).toContain('"order_id": "<text A9-9A9AA9>"');
    expect(text).toContain('"status": "completed"');
    expect(text).toContain('"has_active_tariff": true');
    expect(text).toContain('"balance": "<number, 3 decimals>"');
  });

  it('an error text is kept (with the player hidden), the currency too', async () => {
    const refusal = (message: string) => ({ success: false, message, trace: 'abc' });
    const kept = await run(buypinNet(refusal('Player not found')).fetch);
    expect(kept.files.join('')).toContain('"message": "Player not found"');
    expect(kept.files.join('')).toContain('"trace": "<text aaa>"');
    const named = await run(buypinNet(refusal(`No player ${PLAYER}`)).fetch);
    expect(named.files.join('')).toContain('"message": "<text Aa aaaaaa 9999999999>"');
    const greeting = { success: true, message: 'Hello' };
    expect(shapeOf('VALIDATE_PLAYER', greeting, [])).toEqual({
      success: true,
      message: '<text Aaaaa>',
    });
    expect(shapeOf('ME', { currency: 'UZS', balance: 1.5 }, [])).toEqual({
      currency: 'UZS',
      balance: '<number, 1 decimals>',
    });
  });

  it('says whether our guesses about the order list hold, in counts only (audit L-2)', async () => {
    const factsOf = async (rows: readonly object[], argv: readonly string[] = ARGV) => {
      const { fetch } = buypinNet();
      const { files, lines } = await run((url, init) => {
        const list = url.includes('/orders');
        return list ? Promise.resolve(json({ success: true, data: rows })) : fetch(url, init);
      }, argv);
      const last = (
        JSON.parse(files.join('')) as { records: { assumptions: object }[] }
      ).records.at(-1)?.assumptions;
      expect(lines).toContain(`ORDER LIST ${JSON.stringify(last)}`);
      return last;
    };
    const pack = products.products.oxide.data[0]?.id;
    const right = {
      product_id: pack,
      game_user_id: Number(PLAYER),
      created_at: '2026-12-16T10:00:00+05:00',
    };
    const wrong = { product_id: 8841, game_user_id: '17', created_at: '2026-12-16 10:00' };
    expect(await factsOf([right, wrong])).toEqual({
      rows: 2,
      productIdIsAPackOfThePriceLists: 1,
      gameUserIdIsThePlayer: 1,
      createdAtHasAZone: 1,
    });
    expect(await factsOf([{}], OUT)).toMatchObject({
      rows: 1,
      productIdIsAPackOfThePriceLists: 0,
      gameUserIdIsThePlayer: 'not asked',
    });
  });

  it('a price list without a currency is named on the screen (audit L-6)', async () => {
    const good = await run(buypinNet().fetch);
    expect(good.files.join('')).toContain('"currency": "DOCUMENTED_SHAPE"');
    expect(good.lines).not.toContain('WITHOUT A CURRENCY');
    const list = { success: true, data: [{ id: 'p1', price: '1', is_active: true, rate: 5 }] };
    const { files, lines } = await run(buypinNet(NICK, list).fetch);
    expect(files.join('')).toMatch(/"unknownFields": \[\s*"rate"\s*\]/);
    expect(lines).toContain(
      'PRICES WITHOUT A CURRENCY {"op":"PRODUCTS","game":"oxide","status":200,"currency":"MISSING","unknownFields":["rate"],"priced":0}',
    );
  });

  it('the name found last is hidden in what was read before it, in any letter case', async () => {
    const list = { success: true, data: [{ id: 'p1', name: 'NICK1 pack' }] };
    const { code, files } = await run(buypinNet(NICK, list).fetch);
    expect(code).toBe(0);
    expect(files.join('')).toContain('"name": "<text AAAA9 aaaa>"');
  });

  it.each([
    // "HTTP 200" is in every record; a field name is never masked.
    ['player id', ['--player', '200'], NICK],
    ['zone', ['--game', 'magic-chess', '--player', PLAYER, '--zone', 'DATA'], NICK],
    ['name', ['--player', PLAYER], { success: true, data: { username: 'UserName' } }],
  ])('a %s left anywhere in the text stops the write', async (_what, argv, check) => {
    const { code, files } = await run(buypinNet(check).fetch, [...OUT, '--game', 'oxide', ...argv]);
    expect([code, files]).toEqual([1, []]);
  });

  it('a key that is the text of another secret is refused before any request', async () => {
    const { fetch, seen } = buypinNet();
    const key = { BUYPIN_API_KEY: TEST_KEY };
    const read = (path: string): string => (path === '/same' ? `${TEST_KEY}\n` : 'another text');
    for (const name of ['TON_API_KEY', 'WALLET_ENC_KEY', 'BANK_FEED_API_HASH', 'OTP_PEPPER']) {
      const { code, lines } = await run(fetch, ARGV, { ...key, [name]: TEST_KEY }, read);
      expect([code, lines]).toEqual([2, expect.stringContaining(name)]);
      expect(lines).not.toContain(TEST_KEY);
    }
    const files = ['WALLET_ENC_KEY', 'BANK_FEED_ENC_KEY', 'TON_WITNESS_API_KEY'];
    for (const name of files.map((secret) => `${secret}_FILE`)) {
      const { code, lines } = await run(fetch, ARGV, { ...key, [name]: '/same' }, read);
      expect([code, lines]).toEqual([2, expect.stringContaining(name)]);
      expect(lines).not.toContain('/same');
    }
    expect(seen).toEqual([]);
    expect((await run(fetch, ARGV, { ...key, WALLET_ENC_KEY_FILE: '/other' }, read)).code).toBe(0);
  });

  it('bad arguments or a bad environment send nothing', async () => {
    const { fetch, seen } = fakeBuypin(json({}));
    const oxide = [...OUT, '--game', 'oxide'];
    for (const argv of [
      [],
      // Only a name that .gitignore covers.
      ['--out', 'a.json'],
      ['--out', 'buypin-record-1.txt'],
      oxide,
      [...OUT, '--game', 'steam', '--player', PLAYER],
      [...oxide, '--player', PLAYER, '--zone', '1'],
      [...OUT, '--order', '1'],
    ]) {
      expect(parseRecordArgs(argv)).toBeNull();
      expect((await run(fetch, argv)).code).toBe(2);
    }
    const environments: Record<string, string>[] = [
      {},
      { BUYPIN_API_KEY: TEST_KEY, NODE_ENV: 'production' },
      { BUYPIN_API_KEY: TEST_KEY, NODE_EXTRA_CA_CERTS: '/tmp/ca.pem' },
    ];
    for (const env of environments) {
      const { code, lines } = await run(fetch, ARGV, env);
      expect(code).toBe(2);
      expect(lines).not.toContain(TEST_KEY);
    }
    expect(seen).toEqual([]);
  });
});
