import { AdminBannerBodySchema } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import { BANNER_FIXTURES } from '../../../lib/api/mock/fixtures-banners';
import {
  canonicalHref,
  draftBody,
  draftIssues,
  draftOf,
  emptyDraft,
  sortOrderOf,
  toggledBody,
  type BannerDraft,
} from '../banner-draft';
import { draftFromFields, fieldsOf } from '../banner-fields';
import { nextSortOrder } from '../banner-queries';

const filled = (patch: Partial<BannerDraft> = {}): BannerDraft => ({
  ...emptyDraft(10),
  titleUz: 'Yangi aksiya',
  titleRu: 'Новая акция',
  ...patch,
});

const first = BANNER_FIXTURES[0];
if (first === undefined) throw new Error('fixture');

describe('banner draft: what the editor checks before a save (mirrors the shared schema)', () => {
  it('a new draft needs both titles; nothing else', () => {
    const issues = draftIssues(emptyDraft(10));
    expect(issues.titleUz).toBe('required');
    expect(issues.titleRu).toBe('required');
    expect(draftBody(emptyDraft(10))).toBeNull();
    expect(draftBody(filled())).toEqual({
      titleUz: 'Yangi aksiya',
      titleRu: 'Новая акция',
      textUz: null,
      textRu: null,
      button: null,
      imageSha256: null,
      icon: 'gift',
      theme: 'primary',
      sortOrder: 10,
      isActive: true,
    });
  });

  it('the text under the title goes in both languages or in neither', () => {
    expect(draftIssues(filled({ textUz: 'Faqat uz' })).textRu).toBe('pair');
    expect(draftBody(filled({ textUz: 'Faqat uz' }))).toBeNull();
    expect(draftBody(filled({ textUz: 'Uz', textRu: 'Ru' }))).toMatchObject({
      textUz: 'Uz',
      textRu: 'Ru',
    });
  });

  it('too long and multi-line texts are refused with their own reason', () => {
    expect(draftIssues(filled({ titleUz: 'a'.repeat(121) })).titleUz).toBe('tooLong');
    expect(draftIssues(filled({ titleRu: 'a​b' })).titleRu).toBe('invalid');
  });

  it('the button is all three fields or none', () => {
    const issues = draftIssues(filled({ buttonTextUz: 'Ochish' }));
    expect(issues.buttonTextRu).toBe('incomplete');
    expect(issues.buttonHref).toBe('incomplete');
    expect(issues.buttonTextUz).toBeNull();
    const body = draftBody(
      filled({ buttonTextUz: 'Ochish', buttonTextRu: 'Открыть', buttonHref: ' /store/profile ' }),
    );
    expect(body?.button).toEqual({
      textUz: 'Ochish',
      textRu: 'Открыть',
      href: '/store/profile',
    });
  });

  it.each([
    ['/store/profile', null],
    ['https://t.me/telegram', null],
    ['//evil.example/path', 'href'],
    ['/\\evil.example', 'href'],
    ['http://example.com/', 'href'],
    ['javascript:alert(1)', 'href'],
    ['https://127.0.0.1/', 'href'],
    ['https://xn--80ak6aa92e.com/', 'href'],
    ['/store/../admin', 'href'],
    ['https://ggpin.uz/store', null],
    ['https://shop.ggpin.uz/', null],
    ['https://example.com/', 'href'],
    ['https://ggpin.uz.evil.com/', 'href'],
    ['https://evilggpin.uz/', 'href'],
    ['https://ggpin.uz./', 'href'],
    ['/%2F%2Fevil.example', 'href'],
    ['/store%', 'href'],
    ['/ru/store', 'href'],
  ])('link %s → %s', (href, issue) => {
    const draft = filled({ buttonTextUz: 'Ochish', buttonTextRu: 'Открыть', buttonHref: href });
    expect(draftIssues(draft).buttonHref).toBe(issue);
  });

  it('an https link is written in its canonical form when the field is left; a path is not', () => {
    expect(canonicalHref('https://ggpin.example')).toBe('https://ggpin.example/');
    expect(canonicalHref('/store')).toBe('/store');
    expect(canonicalHref('not a link')).toBe('not a link');
  });

  it('the order is a whole number 0..9999', () => {
    expect(sortOrderOf('0')).toBe(0);
    expect(sortOrderOf(' 9999 ')).toBe(9999);
    expect(sortOrderOf('10000')).toBeNull();
    expect(sortOrderOf('-1')).toBeNull();
    expect(sortOrderOf('1.5')).toBeNull();
    expect(draftIssues(filled({ sortOrder: 'x' })).sortOrder).toBe('invalid');
  });

  it('every body the editor builds passes the shared strict body (with a reason)', () => {
    const body = draftBody(
      filled({
        textUz: 'Uz',
        textRu: 'Ru',
        buttonTextUz: 'Ochish',
        buttonTextRu: 'Открыть',
        buttonHref: 'https://t.me/telegram',
        icon: null,
        theme: 'soft',
      }),
    );
    expect(AdminBannerBodySchema.safeParse({ ...body, reason: 'Yangi aksiya uchun' }).success).toBe(
      true,
    );
  });

  it('a saved banner round-trips: draftOf → body is the banner unchanged', () => {
    expect(draftBody(draftOf(first))).toEqual(toggledBody(first, first.isActive));
  });

  it('the list switch sends the whole banner with isActive set as asked', () => {
    expect(toggledBody(first, !first.isActive)).toMatchObject({
      isActive: !first.isActive,
      sortOrder: 10,
    });
    // Already in that state (another tab switched it): the same body as stored, a no-op edit.
    expect(toggledBody(first, first.isActive)).toMatchObject({ isActive: first.isActive });
  });

  it('the list switch keeps the picture by its sha256 (audit L-2)', () => {
    const sha256 = 'd'.repeat(64);
    const withPicture = {
      ...first,
      image: { sha256, mime: 'image/png' as const, url: `/media/${sha256}.png` },
    };
    expect(toggledBody(withPicture, false).imageSha256).toBe(sha256);
  });

  it('an https link is canonicalised without URL.canParse (missing before Safari 17)', () => {
    const original = Object.getOwnPropertyDescriptor(URL, 'canParse');
    Reflect.deleteProperty(URL, 'canParse');
    try {
      expect(canonicalHref('https://ggpin.uz')).toBe('https://ggpin.uz/');
      expect(canonicalHref('https://ggpin.uz:443x')).toBe('https://ggpin.uz:443x');
    } finally {
      if (original !== undefined) Object.defineProperty(URL, 'canParse', original);
    }
  });

  it('after an unknown outcome the editor is refilled with what was sent', () => {
    const sent = filled({ textUz: 'Uz', textRu: 'Ru', theme: 'accent', icon: null });
    expect(draftFromFields(fieldsOf(sent), emptyDraft(0))).toEqual(sent);
    expect(draftFromFields(null, sent)).toBe(sent);
    // A broken stored value falls back to the editor's own.
    expect(draftFromFields({ theme: 'red', icon: 'skull' }, sent)).toEqual(sent);
  });

  it('a new banner is placed after the last one', () => {
    expect(nextSortOrder([])).toBe(0);
    expect(nextSortOrder(BANNER_FIXTURES)).toBe(40);
    expect(nextSortOrder([{ sortOrder: 9995 }])).toBe(9999);
  });
});
