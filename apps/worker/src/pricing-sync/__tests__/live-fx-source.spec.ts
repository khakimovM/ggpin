import { Logger } from '@nestjs/common';
import { LIVE_FX_SOURCES, type PriceAlertCause, type PriceAlertScope } from '@repo/shared';
import { TonWitnessKey } from '../../config/ton-witness-env';
import { LiveFxSource, spreadFactor } from '../fx-sources/live-fx.source';
import {
  binanceTonUsdt,
  cbuUsdUzs,
  tashkentDay,
  tonapiTonUsd,
} from '../fx-sources/public-rate-clients';
import {
  BINANCE_URL,
  CBU_URL_PREFIX,
  TONAPI_RATES_DOC,
  TONAPI_TON_USD,
  TONAPI_URL,
  binanceTickerDoc,
  cbuUsdDoc,
  fakePriceFetch,
} from './fx-doc-fixtures';

// K1 live FX source on fixtures built from the sources' own docs (fx-doc-fixtures.ts). No network.
const NOW = new Date('2026-12-08T07:00:00.000Z'); // 12:00 in Tashkent
const TODAY = '08.12.2026';

class Alerts {
  readonly raised: [PriceAlertScope, PriceAlertCause][] = [];
  refused(scope: PriceAlertScope, cause: PriceAlertCause): Promise<void> {
    this.raised.push([scope, cause]);
    return Promise.resolve();
  }
}

function source(answers: Record<string, unknown>, alerts = new Alerts(), calls: string[] = []) {
  return new LiveFxSource({
    fetch: fakePriceFetch(answers, calls),
    witness: undefined,
    spreadBps: 150,
    divergenceBps: 200,
    alerts,
    clock: () => NOW,
  });
}

const ALL = {
  [TONAPI_URL]: TONAPI_RATES_DOC,
  [BINANCE_URL]: binanceTickerDoc(),
  [CBU_URL_PREFIX]: cbuUsdDoc(TODAY),
};

describe('live FX source (K1)', () => {
  beforeEach(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('quotes the HIGHER TON price of two agreeing sources and CBU USD + spread, rounded up', async () => {
    const alerts = new Alerts();
    const calls: string[] = [];
    const quotes = await source(ALL, alerts, calls).fetchRates();
    expect(quotes).toEqual([
      // binance 1.372 > tonapi 1.37107…: the dearer TON is the safe side for a cost.
      { pair: 'TON_USDT', rate: '1.37200000', source: LIVE_FX_SOURCES.TON_USDT },
      // 12101.96 × 1.015 = 12283.4894 exactly.
      { pair: 'USDT_UZS', rate: '12283.4894', source: LIVE_FX_SOURCES.USDT_UZS },
    ]);
    expect(alerts.raised).toEqual([]);
    expect(calls).toContain(`${CBU_URL_PREFIX}2026-12-08/`);
  });

  it('a TON price within the divergence keeps tonapi when it is the higher one', async () => {
    const quotes = await source({ ...ALL, [BINANCE_URL]: binanceTickerDoc('1.36') }).fetchRates();
    expect(quotes[0]).toMatchObject({ pair: 'TON_USDT', rate: TONAPI_TON_USD });
  });

  it.each([
    ['above', '1.40'],
    ['below', '1.34'],
  ])('sources more than 2%% apart (%s): no TON_USDT, DIVERGENCE alert', async (_c, price) => {
    const alerts = new Alerts();
    const quotes = await source(
      { ...ALL, [BINANCE_URL]: binanceTickerDoc(price) },
      alerts,
    ).fetchRates();
    expect(quotes.map((q) => q.pair)).toEqual(['USDT_UZS']);
    expect(alerts.raised).toEqual([['TONUSDT', 'DIVERGENCE']]);
  });

  it('CR2: the divergence is measured from the LOWER source (2% of tonapi is not enough)', async () => {
    const alerts = new Alerts();
    // tonapi 1.37107… is 1.97% above 1.3441 measured from itself, but 2.007% from 1.3441.
    const quotes = await source(
      { ...ALL, [BINANCE_URL]: binanceTickerDoc('1.3441') },
      alerts,
    ).fetchRates();
    expect(quotes.map((q) => q.pair)).toEqual(['USDT_UZS']);
    expect(alerts.raised).toEqual([['TONUSDT', 'DIVERGENCE']]);
  });

  it('one TON source down: no TON_USDT (never one source alone), SOURCE alert', async () => {
    const alerts = new Alerts();
    const { [BINANCE_URL]: _dropped, ...withoutBinance } = ALL;
    const quotes = await source(withoutBinance, alerts).fetchRates();
    expect(quotes.map((q) => q.pair)).toEqual(['USDT_UZS']);
    expect(alerts.raised).toEqual([['TONUSDT', 'SOURCE']]);
  });

  it('CBU down: no USDT_UZS, SOURCE alert; TON_USDT still quoted', async () => {
    const alerts = new Alerts();
    const { [CBU_URL_PREFIX]: _dropped, ...withoutCbu } = ALL;
    const quotes = await source(withoutCbu, alerts).fetchRates();
    expect(quotes.map((q) => q.pair)).toEqual(['TON_USDT']);
    expect(alerts.raised).toEqual([['USDTUZS', 'SOURCE']]);
  });

  it('spreadFactor writes 1 + bps/10000 and refuses nonsense', () => {
    expect(spreadFactor(0)).toBe('1.0000');
    expect(spreadFactor(150)).toBe('1.0150');
    expect(() => spreadFactor(-1)).toThrow(RangeError);
    expect(() => spreadFactor(1.5)).toThrow(RangeError);
  });
});

describe('public rate clients: shapes fail closed', () => {
  const fetchOf = (body: unknown, status = 200) =>
    fakePriceFetch({ https: new Response(JSON.stringify(body), { status }) });

  it('tonapi: the documented answer gives its USD price; the key is sent only to tonapi.io', async () => {
    const calls: string[] = [];
    const fetch = fakePriceFetch({ [TONAPI_URL]: TONAPI_RATES_DOC }, calls);
    expect(await tonapiTonUsd({ fetch, witness: undefined })).toBe(TONAPI_TON_USD);
    const key = new TonWitnessKey('k'.repeat(40));
    await tonapiTonUsd({ fetch, witness: { endpoint: 'https://tonapi.io', key } });
    await tonapiTonUsd({ fetch, witness: { endpoint: 'https://testnet.tonapi.io', key } });
    expect(calls.filter((c) => c.startsWith('auth:'))).toEqual(['auth:no', 'auth:yes', 'auth:no']);
  });

  it.each([
    ['no token', { rates: {} }],
    ['two tokens', { rates: { GRAM: { prices: { USD: 1.3 } }, TON: { prices: { USD: 1.3 } } } }],
    ['no USD', { rates: { GRAM: { prices: { RUB: 100 } } } }],
    ['an exponent', { rates: { GRAM: { prices: { USD: 1e-7 } } } }],
    ['a negative price', { rates: { GRAM: { prices: { USD: -1.3 } } } }],
    ['a string price', { rates: { GRAM: { prices: { USD: 'x' } } } }],
  ])('tonapi: %s is refused', async (_case, body) => {
    await expect(tonapiTonUsd({ fetch: fetchOf(body), witness: undefined })).rejects.toThrow(
      'tonapi: SHAPE',
    );
  });

  it('binance: another symbol, a number price or HTTP 418 are refused', async () => {
    await expect(binanceTonUsdt(fetchOf({ symbol: 'BTCUSDT', price: '1.3' }))).rejects.toThrow(
      'SHAPE',
    );
    await expect(binanceTonUsdt(fetchOf({ symbol: 'GRAMUSDT', price: 1.3 }))).rejects.toThrow(
      'SHAPE',
    );
    await expect(binanceTonUsdt(fetchOf(binanceTickerDoc(), 418))).rejects.toThrow('HTTP 418');
  });

  it('cbu: a stale, a far-future or a malformed date, two USD rows, nominal 10 are refused', async () => {
    const cbu = (body: unknown) => cbuUsdUzs(fetchOf(body), NOW);
    await expect(cbu(cbuUsdDoc('30.11.2026'))).rejects.toThrow('cbu: STALE');
    await expect(cbu(cbuUsdDoc('10.12.2026'))).rejects.toThrow('cbu: STALE');
    await expect(cbu(cbuUsdDoc('31.02.2026'))).rejects.toThrow('cbu: SHAPE');
    await expect(cbu([...cbuUsdDoc(TODAY), ...cbuUsdDoc(TODAY)])).rejects.toThrow('cbu: SHAPE');
    await expect(cbu([{ ...cbuUsdDoc(TODAY)[0], Nominal: '10' }])).rejects.toThrow('cbu: SHAPE');
    // Tomorrow's published rate and an ISO date are accepted.
    await expect(cbu(cbuUsdDoc('09.12.2026'))).resolves.toBe('12101.96');
    await expect(cbu(cbuUsdDoc('2026-12-08'))).resolves.toBe('12101.96');
  });

  it('a body over the size cap is refused, and the Tashkent day turns at 19:00 UTC', async () => {
    const huge = new Response('x'.repeat(300 * 1024), { status: 200 });
    await expect(binanceTonUsdt(fakePriceFetch({ https: huge }))).rejects.toThrow('TOO_LARGE');
    expect(tashkentDay(new Date('2026-12-08T18:59:59Z'))).toBe('2026-12-08');
    expect(tashkentDay(new Date('2026-12-08T19:00:00Z'))).toBe('2026-12-09');
  });
});
