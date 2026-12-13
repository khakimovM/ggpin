import { BROADCAST_CAPTION_MAX_LENGTH, BROADCAST_TEXT_MAX_LENGTH } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import { BROADCAST_FIXTURES } from '../../../lib/api/mock/fixtures-broadcasts';
import {
  audienceOf,
  canonicalUrl,
  daysOf,
  draftBody,
  draftIssues,
  draftOf,
  sameDraft,
  textIssue,
  type BroadcastDraft,
} from '../broadcast-draft';

const SHA = 'ab'.repeat(32);

function draft(patch: Partial<BroadcastDraft> = {}): BroadcastDraft {
  return { ...draftOf(null), textUz: 'Salom', textRu: 'Привет', ...patch };
}

describe('broadcast draft model', () => {
  it('limits a text to 4096, and to the 1024 caption once a picture is attached', () => {
    const caption = 'a'.repeat(BROADCAST_CAPTION_MAX_LENGTH + 1);
    expect(textIssue(caption, false)).toBeNull();
    expect(textIssue(caption, true)).toBe('captionTooLong');
    expect(textIssue('a'.repeat(BROADCAST_CAPTION_MAX_LENGTH), true)).toBeNull();
    expect(textIssue('a'.repeat(BROADCAST_TEXT_MAX_LENGTH + 1), false)).toBe('tooLong');
    expect(textIssue('   ', false)).toBe('required');
    expect(textIssue('bidi ‮ override', false)).toBe('invalid');
    expect(textIssue('qator 1\nqator 2 👨‍👩‍👧', false)).toBeNull();
  });

  it('refuses a too-long caption in either language and sends no body', () => {
    const long = draft({ textRu: 'б'.repeat(1100), image: { sha256: SHA, src: null } });
    expect(draftIssues(long)).toMatchObject({ textUz: null, textRu: 'captionTooLong' });
    expect(draftBody(long)).toBeNull();
    expect(draftBody({ ...long, image: null })).not.toBeNull();
  });

  it('keeps the button all or nothing', () => {
    expect(draftBody(draft())).toMatchObject({ button: null });
    const partial = draft({ buttonTextUz: 'Ochish' });
    expect(draftIssues(partial)).toMatchObject({
      buttonTextUz: null,
      buttonTextRu: 'incomplete',
      buttonUrl: 'incomplete',
    });
    expect(draftBody(partial)).toBeNull();
    const full = draft({
      buttonTextUz: 'Ochish',
      buttonTextRu: 'Открыть',
      buttonUrl: 'https://t.me/ggpin_bot',
    });
    expect(draftBody(full)).toMatchObject({
      button: { textUz: 'Ochish', textRu: 'Открыть', url: 'https://t.me/ggpin_bot' },
    });
  });

  it('accepts only a canonical https link without user info', () => {
    const withUrl = (buttonUrl: string) =>
      draftIssues(draft({ buttonTextUz: 'A', buttonTextRu: 'B', buttonUrl })).buttonUrl;
    expect(withUrl('http://ggpin.uz/')).toBe('httpsOnly');
    expect(withUrl('t.me/ggpin_bot')).toBe('httpsOnly');
    expect(withUrl('https://ggpin.uz\\@evil.test/')).toBe('httpsOnly');
    expect(withUrl('https://user@ggpin.uz/')).toBe('httpsOnly');
    expect(withUrl('https://ggpin.uz')).toBe('httpsOnly');
    expect(canonicalUrl('https://ggpin.uz')).toBe('https://ggpin.uz/');
    expect(withUrl(canonicalUrl('https://ggpin.uz'))).toBeNull();
    expect(canonicalUrl('http://ggpin.uz')).toBe('http://ggpin.uz');
  });

  it('builds the audience from the fields; the days must be 1..365', () => {
    expect(audienceOf(draft({ audienceKind: 'locale', locale: 'ru' }))).toEqual({
      kind: 'locale',
      locale: 'ru',
    });
    expect(audienceOf(draft({ audienceKind: 'active', days: '7' }))).toEqual({
      kind: 'active',
      days: 7,
    });
    expect(daysOf('0')).toBeNull();
    expect(daysOf('366')).toBeNull();
    expect(daysOf('1.5')).toBeNull();
    expect(draftIssues(draft({ audienceKind: 'active', days: '0' })).days).toBe('invalid');
    expect(draftBody(draft({ audienceKind: 'active', days: 'x' }))).toBeNull();
  });

  it('reads a saved broadcast back into the same draft', () => {
    const done = BROADCAST_FIXTURES.find((one) => one.status === 'DONE');
    if (done === undefined) throw new Error('fixture');
    const saved = draftOf(done);
    expect(saved.audienceKind).toBe('active');
    expect(saved.days).toBe('30');
    expect(saved.image?.sha256).toBe(done.image?.sha256);
    expect(sameDraft(saved, draftOf(done))).toBe(true);
    expect(sameDraft(saved, { ...saved, textUz: `${saved.textUz}!` })).toBe(false);
    expect(sameDraft(saved, { ...saved, image: null })).toBe(false);
  });
});
