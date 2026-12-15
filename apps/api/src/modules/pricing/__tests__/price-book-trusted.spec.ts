import {
  NOW,
  expectRefused,
  fx,
  ownerTonUzs,
  priceBook,
  request,
  silenceRefusalLogs,
  snapshot,
} from './price-book.fixtures';

silenceRefusalLogs();

// SA L1 (K1/K2 audit): where simulated prices are not allowed, only trusted classes price — FX:
// the owner's `manual`, the pair's live label, or a derived TON_UZS of two such parents; a cost: a
// live Fragment label of the FRAGMENT adapter. An adapter outside the allowlist prices nothing.
// CR minor 4: the derived TON_UZS is re-checked against its parents (derivedFxProblem).
const prod = { NODE_ENV: 'production' } as const;
const tonUsdt = fx({ id: 'p_ton', pair: 'TON_USDT', rate: '3.2', source: 'live:tonapi+binance' });
const usdtUzs = fx({ id: 'p_usdt', pair: 'USDT_UZS', rate: '12500', source: 'live:cbu' });
const derived = fx({ rate: '40000', source: 'derived:p_ton*p_usdt' });

describe('PriceBookService: trusted price sources (SA L1)', () => {
  it.each([
    ['a fixture label', 'fixture'],
    ['a former source name', 'cbu'],
    ['another pair\x27s live label', 'live:cbu'],
    ['a made-up live label', 'live:other'],
    // SA L-b: the owner types USDT_UZS and TON_USDT only; a manual TON_UZS is no owner rate.
    ["the owner's label on TON_UZS itself", 'manual'],
  ])('refuses a TON_UZS rate with %s in production', async (_case, source) => {
    const book = priceBook({ rates: [fx({ source })], snapshots: [snapshot()] }, prod);
    await expectRefused(book.price(request()), 'TON_UZS rate refused: untrusted source');
  });

  it('accepts the owner\x27s rate and a derived rate of two live parents', async () => {
    await expect(
      priceBook({ rates: ownerTonUzs(), snapshots: [snapshot()] }, prod).price(request()),
    ).resolves.toBeDefined();
    await expect(
      priceBook({ rates: [derived, tonUsdt, usdtUzs], snapshots: [snapshot()] }, prod).price(
        request(),
      ),
    ).resolves.toBeDefined();
  });

  it('refuses a derived rate with an untrusted (non-simulator) parent', async () => {
    const book = priceBook(
      { rates: [derived, { ...tonUsdt, source: 'binance' }, usdtUzs], snapshots: [snapshot()] },
      prod,
    );
    await expectRefused(book.price(request()), 'TON_UZS rate refused: untrusted source');
  });

  it('a cost must carry a live label of an allowlisted adapter', async () => {
    for (const source of ['fixture', 'fragment', 'live:fragment-usd:']) {
      const book = priceBook({ rates: ownerTonUzs(), snapshots: [snapshot({ source })] }, prod);
      await expectRefused(book.price(request()), 'cost snapshot from an untrusted source refused');
    }
    // Not even under Fragment's own live label: the label belongs to the adapter.
    for (const source of ['fixture', 'live:fragment-usd:15000']) {
      const other = snapshot({ adapter: 'RESELLER_STARS', source });
      const book = priceBook({ rates: ownerTonUzs(), snapshots: [other] }, prod);
      await expectRefused(book.price(request()), 'cost snapshot from an untrusted source refused');
    }
  });

  it('is not applied where simulated prices are allowed (tests, dev opt-in)', async () => {
    const book = priceBook({
      rates: [fx({ source: 'fixture' })],
      snapshots: [snapshot({ source: 'x' })],
    });
    await expect(book.price(request())).resolves.toBeDefined();
  });
});

describe('PriceBookService: derived TON_UZS re-check (D-35 (h), CR minor 4)', () => {
  it('refuses a derived rate that does not equal its parents\x27 product', async () => {
    const book = priceBook(
      { rates: [{ ...derived, rate: '41000' }, tonUsdt, usdtUzs], snapshots: [snapshot()] },
      prod,
    );
    await expectRefused(
      book.price(request()),
      'TON_UZS rate refused: derived rate differs from its parents',
    );
  });

  it('refuses a derived rate whose parent is older than FX_MAX_AGE_MS', async () => {
    const old = new Date(NOW.getTime() - 1_800_001);
    const book = priceBook(
      { rates: [derived, { ...tonUsdt, createdAt: old }, usdtUzs], snapshots: [snapshot()] },
      prod,
    );
    await expectRefused(
      book.price(request()),
      'TON_UZS rate refused: parent TON_USDT of the derived rate is stale',
    );
  });
});
