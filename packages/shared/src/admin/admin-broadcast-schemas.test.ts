import { describe, expect, it } from 'vitest';
import {
  AdminBroadcastAudienceQuerySchema,
  AdminBroadcastDraftBodySchema,
  AdminBroadcastListQuerySchema,
  BROADCAST_CAPTION_MAX_LENGTH,
  BROADCAST_TEXT_MAX_LENGTH,
  broadcastCaptionProblems,
  isCanonicalHttpsUrl,
} from './index';

const SHA = 'b'.repeat(64);
const DRAFT = {
  textUz: 'Salom',
  textRu: 'Привет',
  button: null,
  audience: { kind: 'all' },
  imageSha256: null,
};

describe('broadcast draft schema (docs/04 «Rassilka», D-106)', () => {
  it('accepts a minimal draft and a full one', () => {
    expect(AdminBroadcastDraftBodySchema.safeParse(DRAFT).success).toBe(true);
    const full = {
      ...DRAFT,
      textUz: 'Qator 1\nQator 2 👨‍👩‍👧',
      button: { textUz: 'Ochish', textRu: 'Открыть', url: 'https://ggpin.uz/promo' },
      audience: { kind: 'active', days: 30 },
      imageSha256: SHA,
    };
    expect(AdminBroadcastDraftBodySchema.safeParse(full).success).toBe(true);
  });

  it('is strict: an unknown field is refused', () => {
    expect(AdminBroadcastDraftBodySchema.safeParse({ ...DRAFT, status: 'SENDING' }).success).toBe(
      false,
    );
  });

  it.each([
    ['empty text', { textUz: '   ' }],
    ['text over 4096', { textRu: 'я'.repeat(BROADCAST_TEXT_MAX_LENGTH + 1) }],
    ['a bidi override', { textUz: 'abc\u202Edef' }],
    ['a carriage return', { textUz: 'a\r\nb' }],
    ['a locale audience without its locale', { audience: { kind: 'locale' } }],
    ['active for 0 days', { audience: { kind: 'active', days: 0 } }],
    ['active for 366 days', { audience: { kind: 'active', days: 366 } }],
    ['an unknown audience', { audience: { kind: 'everyone' } }],
    ['a short sha256', { imageSha256: 'abc' }],
  ])('refuses %s', (_name, change) => {
    expect(AdminBroadcastDraftBodySchema.safeParse({ ...DRAFT, ...change }).success).toBe(false);
  });
});

describe('broadcast button URL', () => {
  it.each([
    ['https://ggpin.uz/promo', true],
    ['https://t.me/ggpin_bot?start=promo', true],
    ['http://ggpin.uz/', false],
    ['javascript:alert(1)', false],
    ['tg://resolve?domain=x', false],
    ['https://ggpin.uz\\@evil.test/', false],
    ['https://user:pw@ggpin.uz/', false],
    ['https://GGPIN.uz/', false], // not canonical: the checked host must be the one shown
    ['https://localhost/', false],
    ['not a url', false],
    ['https://:pw@ggpin.uz/', false],
  ])('%s -> %s', (url, ok) => {
    expect(isCanonicalHttpsUrl(url)).toBe(ok);
  });
});

describe('caption limit with a picture (D-106)', () => {
  const long = 'x'.repeat(BROADCAST_CAPTION_MAX_LENGTH + 1);

  it('1024 fits a caption, 1025 does not, per language', () => {
    const exact = 'x'.repeat(BROADCAST_CAPTION_MAX_LENGTH);
    expect(broadcastCaptionProblems({ textUz: exact, textRu: exact, imageSha256: SHA })).toEqual(
      [],
    );
    expect(broadcastCaptionProblems({ textUz: 'ok', textRu: long, imageSha256: SHA })).toEqual([
      'textRu',
    ]);
    expect(broadcastCaptionProblems({ textUz: long, textRu: long, imageSha256: SHA })).toEqual([
      'textUz',
      'textRu',
    ]);
  });

  it('without a picture the 4096 text limit applies', () => {
    expect(broadcastCaptionProblems({ textUz: long, textRu: long, imageSha256: null })).toEqual([]);
  });
});

describe('broadcast queries', () => {
  it('audience query fields become { audience }', () => {
    expect(AdminBroadcastAudienceQuerySchema.parse({ kind: 'locale', locale: 'ru' })).toEqual({
      audience: { kind: 'locale', locale: 'ru' },
    });
    expect(AdminBroadcastAudienceQuerySchema.parse({ kind: 'active', days: '14' })).toEqual({
      audience: { kind: 'active', days: 14 },
    });
  });

  it('audience fields that do not belong to the kind are refused', () => {
    expect(AdminBroadcastAudienceQuerySchema.safeParse({ kind: 'all', days: '3' }).success).toBe(
      false,
    );
    expect(AdminBroadcastAudienceQuerySchema.safeParse({ kind: 'active' }).success).toBe(false);
  });

  it('list limit is at most 100', () => {
    expect(AdminBroadcastListQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(AdminBroadcastListQuerySchema.safeParse({ limit: '100' }).success).toBe(true);
  });
});
