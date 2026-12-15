import type { OrderDetail, OrderRecipient } from '@repo/shared';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderApp, type TestLocale } from '../../auth/__tests__/test-utils';
import { OrderRow } from '../../account/OrderRow';
import { OrderTable } from '../../account/OrderTable';
import { OrderStatusView } from '../OrderStatusView';

// What an order is called and who it is for, on every screen that says it. The API does not send
// `skuLabel` yet (D-107), so the names are checked with the key, with null and without it.

const order = (extra: Partial<OrderDetail>): OrderDetail => ({
  id: 'o1',
  number: 1042,
  status: 'DELIVERED',
  productId: 'p1',
  productSlug: 'pubg-mobile',
  productName: 'PUBG Mobile',
  skuId: 's1',
  quantity: 660,
  recipient: { displayName: 'SardorPRO', fields: { playerId: '5123456789' } },
  priceTiyin: '12075000',
  discountTiyin: '0',
  totalTiyin: '12075000',
  currency: 'UZS',
  createdAt: '2026-11-08T10:02:00.000Z',
  deliveredAt: null,
  timeline: [{ status: 'PAID', at: '2026-11-08T10:02:00.000Z' }],
  voucher: null,
  ...extra,
});
const TELEGRAM: OrderRecipient = { displayName: 'Aziz', fields: { username: 'aziz_k' } };
const STARS = {
  productSlug: 'telegram-stars',
  productName: 'Telegram Stars',
  quantity: 50,
  recipient: TELEGRAM,
};
const PREMIUM = {
  productSlug: 'telegram-premium',
  productName: 'Telegram Premium',
  quantity: 3,
  recipient: TELEGRAM,
};
const player = (fields: Record<string, string>, displayName = 'SardorPRO') => ({
  recipient: { displayName, fields },
});

/** The text with every kind of space made a plain one. */
function text(ui: ReactElement, locale: TestLocale = 'uz'): string {
  const { container, unmount } = renderApp(ui, { locale });
  const all = (container.textContent ?? '').replace(/\s+/g, ' ');
  unmount();
  return all;
}
const historyText = (o: OrderDetail) => text(<OrderRow order={o} href="/x" />);
const pageText = (o: OrderDetail, locale?: TestLocale) =>
  text(<OrderStatusView order={o} homeHref="/" productHref="/p" />, locale);

/** The page from 768 px: the product and the recipient are in the side panel. */
function panelText(o: OrderDetail): string {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(min-width: 768px)',
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  try {
    const web = { historyHref: '/h' };
    return text(<OrderStatusView order={o} homeHref="/" productHref="/p" web={web} />);
  } finally {
    vi.unstubAllGlobals();
  }
}

describe('the recipient, read by key name', () => {
  it.each<[string, OrderRecipient['fields'], string, string]>([
    ['a player id', { playerId: '5123456789' }, 'SardorPRO', 'SardorPRO · ID 5123456789 · #1042'],
    [
      'an id and a zone in any order',
      { zone: '2051', playerId: '84512376' },
      'SardorPRO',
      'SardorPRO · ID 84512376 (2051) · #1042',
    ],
    ['no nickname', { playerId: '5123456789' }, '5123456789', 'ID 5123456789 · #1042'],
    [
      'an unknown key beside the known one',
      { server: 'eu', playerId: '5123456789' },
      'SardorPRO',
      'SardorPRO · ID 5123456789 · #1042',
    ],
    ['only unknown keys', { login: 'sardor_steam' }, 'SardorPRO', 'SardorPRO · #1042'],
    ['nothing stored', {}, '—', '— · #1042'],
    ['a Telegram username', { username: 'aziz_k' }, 'Aziz', '@aziz_k · #1042'],
  ])('%s', (_name, fields, displayName, expected) => {
    const o = order(player(fields, displayName));
    const row = historyText(o);
    expect(row).toContain(expected);
    expect(row.includes('@')).toBe('username' in fields);
    expect(text(<OrderTable orders={[o]} hrefOf={() => '/x'} />)).toContain(expected);
  });
});

describe('a game order', () => {
  it.each<[string, Partial<OrderDetail>, string, string]>([
    ['with the pack', { skuLabel: '660 UC' }, 'PUBG Mobile · 660 UC', '660 UC'],
    ['pack null', { skuLabel: null }, 'PUBG Mobile', 'PUBG Mobile'],
    ['pack not sent', {}, 'PUBG Mobile', 'PUBG Mobile'],
  ])('%s', (_name, extra, title, pack) => {
    const o = order(extra);
    const who = 'SardorPRO · ID 5123456789';
    expect(historyText(o)).toContain(`${title}${who} · #1042`);
    const page = pageText(o);
    expect(page.startsWith(`${title}Buyurtma #1042`)).toBe(true);
    expect(page).toContain(who);
    expect(page).toContain(`SardorPRO hisobiga ${pack} tushdi`);
    expect(page).not.toContain('@');
    const panel = panelText(o);
    expect(panel).toContain(`${title}${who}`);
    expect(panel).not.toContain('@');
  });

  it('the number of a pack is never split between two lines', () => {
    const { container } = renderApp(
      <OrderRow order={order({ skuLabel: '5 532 olmos' })} href="/x" />,
    );
    expect(container.textContent).toContain('PUBG Mobile · 5\u00a0532\u00a0olmos');
  });

  it('in progress, in Russian', () => {
    const page = pageText(order({ status: 'PROCESSING', skuLabel: '660 UC' }), 'ru');
    expect(page).toContain('На аккаунт SardorPRO отправляется 660 UC. Обычно 1–2 минуты.');
  });

  it('a gift card names the product together with the pack', () => {
    const page = pageText(
      order({ productName: 'Roblox', skuLabel: '$10', voucher: { code: 'X' } }),
    );
    expect(page).toContain('Roblox · $10 sovg‘a kartasi kodi pastda');
  });
});

describe('Stars and Premium read the same whether the pack is sent or not', () => {
  it.each<[string, Partial<OrderDetail>, string, string]>([
    ['Stars', STARS, '50 ⭐', 'Telegram Stars'],
    ['Premium', PREMIUM, '3 oylik Premium', 'Telegram Premium'],
  ])('%s', (_name, product, label, name) => {
    for (const extra of [{}, { skuLabel: null }, { skuLabel: label }, { skuLabel: '3 oylik' }]) {
      const o = order({ ...product, ...extra });
      expect(historyText(o)).toContain(`${label}@aziz_k · #1042`);
      const page = pageText(o);
      expect(page.startsWith(`${name}Buyurtma #1042`)).toBe(true);
      expect(page).toContain('@aziz_k · Aziz');
      expect(page).toContain(`@aziz_k hisobiga ${label} tushdi`);
      expect(panelText(o)).toContain(`${name} · ${label}@aziz_k · Aziz`);
    }
  });
});
