import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `GET /catalog/banners` on the web (security audit L-3): each row is checked on its own, so one
// row the shared schema refuses is dropped instead of failing the list (a failed list brings the
// built-in default banners back, which the owner may have switched off).

const ok = (data: unknown): Response =>
  new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const good = {
  id: 'banner-default-referral',
  title: 'Do‘stlaringizni taklif qiling',
  text: null,
  imageUrl: null,
  icon: 'percent',
  theme: 'primary',
  cta: { label: 'Havolani olish', href: '/store/profile' },
};
const external = { ...good, id: 'banner-channel', cta: { label: 'Kanal', href: 'https://t.me/x' } };

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getBanners', () => {
  it('drops a row the shared rule refuses and keeps the rest in order', async () => {
    const rows = [
      good,
      { ...good, id: 'evil-host', cta: { label: 'x', href: 'https://ggpin.uz.evil.com/' } },
      { ...good, id: 'bad-theme', theme: 'red' },
      { ...good, id: 'escaped', cta: { label: 'x', href: '/%2F%2Fevil.test' } },
      'not an object',
      external,
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(ok(rows))),
    );
    const { getBanners } = await import('../catalog');
    const banners = await getBanners('uz');
    expect(banners.map((one) => one.id)).toEqual(['banner-default-referral', 'banner-channel']);
  });

  it('all rows bad is an empty list (no strip), not an error (no defaults)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(ok([{ ...good, theme: 'red' }]))),
    );
    const { getBanners } = await import('../catalog');
    await expect(getBanners('ru')).resolves.toEqual([]);
  });

  it('an answer that is not a list still fails (the defaults then show)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(ok({ banners: [good] }))),
    );
    const { getBanners } = await import('../catalog');
    await expect(getBanners('uz')).rejects.toThrow();
  });
});

describe('validBanners', () => {
  it('works without URL.canParse (missing before Safari 17)', async () => {
    const { validBanners } = await import('../catalog');
    const original = Object.getOwnPropertyDescriptor(URL, 'canParse');
    Reflect.deleteProperty(URL, 'canParse');
    try {
      expect(validBanners([good, external]).map((one) => one.id)).toEqual([
        'banner-default-referral',
        'banner-channel',
      ]);
    } finally {
      if (original !== undefined) Object.defineProperty(URL, 'canParse', original);
    }
  });
});
