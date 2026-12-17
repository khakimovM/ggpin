import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MESSAGES } from '../../../../i18n/messages';
import type { SiteProductLookup } from '../../catalog-server';
import { settleServerTree } from '../../landing/__tests__/render-server';
import { ProductSeoPage } from '../ProductSeoPage';
import { SEO_GAMES, type SeoGameSlug } from '../seo-games';
import { seoProduct } from '../seo-products';
import { NOT_FOUND, ok, PREMIUM, UNAVAILABLE } from './product-kit';

vi.mock(
  'next-intl/server',
  async () => (await import('../../shell/__tests__/intl-server-mock')).intlServerMock,
);
vi.mock('../../../../csp/request-nonce', () => ({ requestNonce: () => Promise.resolve('n0nce') }));
const catalog = vi.hoisted(() => ({ lookup: null as SiteProductLookup | null }));
vi.mock('../product-data', () => ({ loadProduct: () => Promise.resolve(catalog.lookup) }));
vi.mock('../../catalog-server', () => ({ getSiteProducts: () => Promise.resolve([]) }));
vi.mock('../../shell/site-links', () => ({
  siteLinks: () => ({
    bot: 'https://t.me/test_bot',
    botHandle: '@b',
    channel: null,
    support: null,
  }),
}));

const PUBG = {
  ...PREMIUM,
  id: 'p_pubg',
  slug: 'pubg-mobile',
  name: 'PUBG Mobile',
  regionBadge: 'GLOBAL',
  skus: [
    { id: 'sku_60', label: '60 UC', quantity: 60, tab: null, fromPriceTiyin: '1215000' },
    { id: 'sku_325', label: '325 UC', quantity: 325, tab: null, fromPriceTiyin: '6100000' },
  ],
};

const draw = async (slug: SeoGameSlug, locale: 'uz' | 'ru') =>
  render(await settleServerTree(await ProductSeoPage({ locale, seo: seoProduct(slug) })));

beforeEach(() => {
  catalog.lookup = NOT_FOUND;
});

describe.each(['uz', 'ru'] as const)('a game that is not on sale yet (%s)', (locale) => {
  const copy = MESSAGES[locale].site;

  it.each(SEO_GAMES.map((game) => [game.path, game] as const))(
    '%s: says so, lists its packs, and offers no way to buy and no price',
    async (_path, game) => {
      const { container } = await draw(game.slug, locale);
      const texts = copy.product[game.contentKey];
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(texts.heading);
      const main = screen.getByRole('heading', { level: 1 }).closest('section');
      expect(within(main as HTMLElement).getByText(copy.products.soon)).toBeInTheDocument();
      expect(screen.getByText(copy.product.game.soon)).toBeInTheDocument();
      const list = screen.getByRole('list', { name: texts.packages.label });
      expect(within(list).getAllByRole('listitem')).toHaveLength(game.packs.length);

      expect(container.textContent).not.toMatch(/\d\s*(so‘m|сум)/);
      expect(screen.queryByRole('radiogroup')).toBeNull();
      expect(container.querySelector('a[href*="/store"]')).toBeNull();
      expect(screen.queryByRole('button', { name: copy.product.common.buy.label })).toBeNull();
      // The way in that works today stays.
      expect(screen.getAllByRole('link', { name: copy.product.common.telegram })).not.toHaveLength(
        0,
      );
    },
  );

  it('helps all the same: where the id is, the steps and the questions', async () => {
    await draw('pubg-mobile', locale);
    const { id, faq, how } = copy.product.pubg;
    for (const title of [id.title, faq.title, how.title]) {
      expect(screen.getByRole('heading', { level: 2, name: title })).toBeInTheDocument();
    }
    for (const step of [id.s1, id.s2, id.s3]) expect(screen.getByText(step)).toBeInTheDocument();
  });
});

describe('the same page once the owner switches the game on', () => {
  it('shows the packs and the prices of the API and the buy button, and "Tez orada" is gone', async () => {
    catalog.lookup = ok(PUBG);
    await draw('pubg-mobile', 'uz');
    const copy = MESSAGES.uz.site.product;
    const group = screen.getByRole('radiogroup', { name: copy.pubg.packages.label });
    expect(within(group).getAllByRole('radio')).toHaveLength(2);
    expect(screen.getByRole('link', { name: /^Sotib olish · 12\s150/ })).toHaveAttribute(
      'href',
      '/store/products/pubg-mobile',
    );
    expect(screen.getByText('GLOBAL')).toBeInTheDocument();
    expect(screen.queryByText(copy.game.soon)).toBeNull();
    expect(screen.queryByText('1\u202F800 UC')).toBeNull();
  });
});

describe('the picture of the hero', () => {
  const pictures = (container: HTMLElement) =>
    [...container.querySelectorAll('img')].map((image) => [
      new URL(image.getAttribute('src') ?? '', 'http://x').pathname,
      image.getAttribute('alt'),
      image.getAttribute('loading'),
    ]);
  const uploaded = (letter: string) => ({
    ...PUBG,
    imageUrl: `/media/${letter.repeat(64)}.jpg`,
  });

  it("is the uploaded one, named after the product, never loaded late; a new one is the next answer's", async () => {
    for (const letter of ['a', 'b']) {
      catalog.lookup = ok(uploaded(letter));
      const { container, unmount } = await draw('pubg-mobile', 'uz');
      expect(pictures(container)).toEqual([[uploaded(letter).imageUrl, 'PUBG Mobile', null]]);
      unmount();
    }
  });

  it('leaves the glyph when it does not load', async () => {
    catalog.lookup = ok(uploaded('a'));
    const { container } = await draw('pubg-mobile', 'uz');
    const frame = container.querySelector('img')?.parentElement;
    expect(frame?.querySelector('svg')).not.toBeNull();
    fireEvent.error(screen.getByRole('img', { name: 'PUBG Mobile' }));
    expect(container.querySelector('img')).toBeNull();
    expect(frame?.querySelector('svg')).not.toBeNull();
  });

  it.each([
    ['no usable path', ok({ ...PUBG, imageUrl: 'nothing' })],
    ['a game that is off', NOT_FOUND],
    ['a catalog that is down', UNAVAILABLE],
  ])('is not there with %s', async (_name, lookup) => {
    catalog.lookup = lookup;
    expect(pictures((await draw('pubg-mobile', 'uz')).container)).toEqual([]);
  });
});

describe('a game that is on but has no pack to sell', () => {
  it.each(['uz', 'ru'] as const)('%s: says so, with no way to buy', async (locale) => {
    catalog.lookup = ok({ ...PUBG, skus: [] });
    const { container } = await draw('pubg-mobile', locale);
    const { common, game } = MESSAGES[locale].site.product;
    expect(screen.getByText(game.noPackages)).toBeInTheDocument();
    expect(screen.queryByText(game.soon)).toBeNull();
    expect(container.querySelector('a[href*="/store"]')).toBeNull();
    expect(screen.queryByRole('link', { name: new RegExp(common.buy.label) })).toBeNull();
    expect(screen.queryByRole('button', { name: new RegExp(common.buy.label) })).toBeNull();
    expect(screen.getAllByRole('link', { name: common.telegram })).not.toHaveLength(0);
  });
});

describe('the catalog cannot be read', () => {
  it('neither promises nor denies: a note, no buy button, the bot stays', async () => {
    catalog.lookup = UNAVAILABLE;
    const { container } = await draw('free-fire', 'uz');
    expect(screen.getByText(MESSAGES.uz.site.product.game.unknown)).toBeInTheDocument();
    expect(screen.queryByText(MESSAGES.uz.site.product.game.soon)).toBeNull();
    expect(container.querySelector('a[href*="/store"]')).toBeNull();
  });
});
