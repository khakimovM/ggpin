// Answers of the three live rate sources, built ONLY from their official documentation (K1); no
// value here was fetched from the services themselves. Field names, types and example values:
//
// - tonapi: https://tonapi.io/v2/openapi.yml (opentonapi, "REST api to TON blockchain explorer"
//   2.0.0, read 2026-12-08), operation getRates `GET /v2/rates`: 200 = `{ rates: { <token>:
//   TokenRates } }`; TokenRates.prices `additionalProperties: number`, example
//   `{"GRAM": 1.3710752873163712}`; diff_24h example `{"GRAM": "-1.28%"}`. The token key of `rates`
//   is not exemplified: the requested token `gram` upper-cased, like the prices example.
// - Binance spot: https://github.com/binance/binance-spot-api-docs rest-api.md, "Symbol price
//   ticker" `GET /api/v3/ticker/price`, response `{ "symbol": "LTCBTC", "price": "4.00000200" }`
//   (the symbol here is ours, GRAMUSDT; the price format is the documented one).
// - Central Bank of Uzbekistan: https://cbu.uz/ru/arkhiv-kursov-valyut/veb-masteram/ (read
//   2026-12-08): fields id, Code, Ccy, CcyNm_RU, CcyNm_UZ, CcyNm_UZC, CcyNm_EN, Nominal, Rate, Diff,
//   Date; its example rate USD = 12101.96 (+17.49). The page shows no JSON literal: strings for the
//   values and `dd.mm.yyyy` for Date are our assumption, marked NOT YET SEEN LIVE in the client.

export const TONAPI_RATES_DOC = {
  rates: {
    GRAM: {
      prices: { USD: 1.3710752873163712 },
      diff_24h: { USD: '-1.28%' },
      diff_7d: { USD: '-2.74%' },
      diff_30d: { USD: '-0.56%' },
    },
  },
} as const;

/** tonapi's documented TON price, as the client prints it. */
export const TONAPI_TON_USD = '1.3710752873163712';

export const binanceTickerDoc = (price = '1.37200000') => ({ symbol: 'GRAMUSDT', price });

export const cbuUsdDoc = (date: string, rate = '12101.96') => [
  {
    id: 69,
    Code: '840',
    Ccy: 'USD',
    CcyNm_RU: 'Доллар США',
    CcyNm_UZ: 'AQSH dollari',
    CcyNm_UZC: 'АҚШ доллари',
    CcyNm_EN: 'US Dollar',
    Nominal: '1',
    Rate: rate,
    Diff: '17.49',
    Date: date,
  },
];

/** A fetch fake answering by URL prefix; every other URL is refused (no network in tests). */
export function fakePriceFetch(
  answers: Readonly<Record<string, unknown>>,
  calls: string[] = [],
): (url: string, init: RequestInit) => Promise<Response> {
  return (url, init) => {
    calls.push(url);
    const headers = new Headers(init.headers);
    calls.push(`auth:${headers.has('authorization') ? 'yes' : 'no'}`);
    const key = Object.keys(answers).find((prefix) => url.startsWith(prefix));
    if (key === undefined) return Promise.reject(new TypeError('fetch refused in tests'));
    const body = answers[key];
    if (body instanceof Response) return Promise.resolve(body);
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  };
}

export const TONAPI_URL = 'https://tonapi.io/v2/rates?tokens=gram&currencies=usd';
export const BINANCE_URL = 'https://data-api.binance.vision/api/v3/ticker/price?symbol=GRAMUSDT';
export const CBU_URL_PREFIX = 'https://cbu.uz/ru/arkhiv-kursov-valyut/json/USD/';
