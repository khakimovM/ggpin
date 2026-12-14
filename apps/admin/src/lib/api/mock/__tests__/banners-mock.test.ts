import {
  AdminBannerResponseSchema,
  AdminBannerSchema,
  BANNER_MAX_COUNT,
  CSRF_HEADER,
} from '@repo/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MOCK_JOURNAL_KEY } from '../mock-journal';
import { MOCK_STATE_KEY, writeMockState } from '../mock-state';
import { createMockTransport } from '../transport';

// The dev mock of the banner routes follows docs/04 «Bannerlar»: OWNER writes, every role reads,
// at most BANNER_MAX_COUNT banners, a picture must be an upload, an unchanged edit writes nothing.

const BASE = 'http://localhost:5000/api/v1';
const transport = createMockTransport({
  apiBaseUrl: BASE,
  now: () => new Date('2026-12-14T07:00Z'),
});
let keyNo = 0;

interface Reply {
  status: number;
  body: { data?: unknown; error?: { code: string; details?: unknown } };
}

async function call(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, key?: string) {
  keyNo += 1;
  const response = await transport({
    method,
    url: `${BASE}${path}`,
    headers: {
      [CSRF_HEADER]: 'csrf',
      'content-type': 'application/json',
      'idempotency-key': key ?? `key_banner_${String(keyNo).padStart(4, '0')}`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return response as Reply;
}

const BODY = {
  titleUz: 'Yangi aksiya',
  titleRu: 'Новая акция',
  textUz: null,
  textRu: null,
  button: { textUz: 'Ochish', textRu: 'Открыть', href: '/store' },
  imageSha256: null,
  icon: 'zap',
  theme: 'soft',
  sortOrder: 5,
  isActive: true,
  reason: 'Yangi aksiya uchun banner',
};

const list = async () =>
  z.array(AdminBannerSchema).parse((await call('GET', '/admin/banners')).body.data);

beforeEach(() => {
  sessionStorage.removeItem(MOCK_JOURNAL_KEY);
  sessionStorage.removeItem(MOCK_STATE_KEY);
  writeMockState({ signedIn: true, role: 'OWNER' });
});

describe('mock banners', () => {
  it('lists the fixtures in order; a create lands in its place and is audited', async () => {
    expect((await list()).map((one) => one.sortOrder)).toEqual([10, 20, 30]);
    const reply = await call('POST', '/admin/banners', BODY);
    expect(reply.status).toBe(200);
    const created = AdminBannerResponseSchema.parse(reply.body.data);
    expect(created.applied).toBe(true);
    expect((await list())[0]?.id).toBe(created.banner.id);
  });

  it('a replay of the same key answers the first result without a second banner', async () => {
    await call('POST', '/admin/banners', BODY, 'key_banner_replay_01');
    const again = await call('POST', '/admin/banners', BODY, 'key_banner_replay_01');
    expect(AdminBannerResponseSchema.parse(again.body.data).applied).toBe(false);
    expect(await list()).toHaveLength(4);
  });

  it('refuses the 21st banner with BANNER_LIMIT at path banner', async () => {
    for (let i = (await list()).length; i < BANNER_MAX_COUNT; i += 1) {
      expect((await call('POST', '/admin/banners', BODY)).status).toBe(200);
    }
    const reply = await call('POST', '/admin/banners', BODY);
    expect(reply.status).toBe(400);
    expect(reply.body.error?.details).toEqual({
      fields: [{ path: 'banner', code: 'BANNER_LIMIT' }],
    });
  });

  it('refuses a picture that was never uploaded with MEDIA_NOT_FOUND', async () => {
    const reply = await call('POST', '/admin/banners', { ...BODY, imageSha256: 'a'.repeat(64) });
    expect(reply.body.error?.details).toEqual({
      fields: [{ path: 'imageSha256', code: 'MEDIA_NOT_FOUND' }],
    });
  });

  it('an unchanged edit writes nothing; a change and a delete do', async () => {
    const [first] = await list();
    if (first === undefined) throw new Error('fixture');
    const same = {
      titleUz: first.titleUz,
      titleRu: first.titleRu,
      textUz: first.textUz,
      textRu: first.textRu,
      button: first.button,
      imageSha256: null,
      icon: first.icon,
      theme: first.theme,
      sortOrder: first.sortOrder,
      isActive: first.isActive,
    };
    const noop = await call('PATCH', `/admin/banners/${first.id}`, same);
    expect(noop.body.data).toMatchObject({ auditId: null, applied: false });
    const off = await call('PATCH', `/admin/banners/${first.id}`, { ...same, isActive: false });
    expect(AdminBannerResponseSchema.parse(off.body.data).banner.isActive).toBe(false);
    const gone = await call('POST', `/admin/banners/${first.id}/delete`, {
      reason: 'Eskirgan banner',
    });
    expect(gone.body.data).toMatchObject({ id: first.id, applied: true });
    expect((await list()).map((one) => one.id)).not.toContain(first.id);
    expect((await call('POST', `/admin/banners/${first.id}/delete`, {})).status).toBe(404);
  });

  it('SUPPORT reads the banners, but a write is the API’s 404', async () => {
    writeMockState({ signedIn: true, role: 'SUPPORT' });
    expect(await list()).toHaveLength(3);
    expect((await call('POST', '/admin/banners', BODY)).status).toBe(404);
  });
});
