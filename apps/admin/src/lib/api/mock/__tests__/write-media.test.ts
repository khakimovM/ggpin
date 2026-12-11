import { AdminMediaUploadResponseSchema, CSRF_HEADER, MEDIA_PATH_PATTERN } from '@repo/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { MOCK_JOURNAL_KEY } from '../mock-journal';
import { MOCK_STATE_KEY, writeMockState } from '../mock-state';
import { createMockTransport } from '../transport';

// The dev mock of `POST /admin/media` (D-105) behaves like the API: magic bytes decide the type,
// the same file again is the same picture with nothing written.

const BASE = 'http://localhost:5000/api/v1';
const transport = createMockTransport({
  apiBaseUrl: BASE,
  now: () => new Date('2026-12-11T09:00:00Z'),
});

const base64Of = (bytes: readonly number[]) => btoa(String.fromCharCode(...bytes));

/** A PNG signature and IHDR chunk of a 2×3 picture (enough for the mock's size read). */
const PNG = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2,
  0, 0, 0, 3, 8, 6, 0, 0, 0,
];
const SVG = [...new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')];

async function upload(bytes: readonly number[], key: string) {
  const response = await transport({
    method: 'POST',
    url: `${BASE}/admin/media`,
    headers: {
      [CSRF_HEADER]: 'csrf',
      'content-type': 'application/json',
      'idempotency-key': key,
    },
    body: JSON.stringify({ fileBase64: base64Of(bytes) }),
  });
  return response as {
    status: number;
    body: { success: boolean; data?: unknown; error?: { code: string; details?: unknown } };
  };
}

beforeEach(() => {
  window.sessionStorage.removeItem(MOCK_JOURNAL_KEY);
  window.sessionStorage.removeItem(MOCK_STATE_KEY);
  writeMockState({ signedIn: true, role: 'OWNER', writeScenario: 'ok' });
});

describe('mock media upload', () => {
  it('stores a PNG once; the same file under a new key is the same picture, nothing written', async () => {
    const first = AdminMediaUploadResponseSchema.parse(
      (await upload(PNG, 'key_media_0001')).body.data,
    );
    expect(first).toMatchObject({
      applied: true,
      media: { mime: 'image/png', width: 2, height: 3 },
    });
    expect(first.auditId).not.toBeNull();
    expect(first.media.url).toMatch(MEDIA_PATH_PATTERN);
    const again = AdminMediaUploadResponseSchema.parse(
      (await upload(PNG, 'key_media_0002')).body.data,
    );
    expect(again).toEqual({ ...first, applied: false, auditId: null });
  });

  it('refuses an SVG as MEDIA_TYPE on fileBase64', async () => {
    const refused = await upload(SVG, 'key_media_0003');
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { fields: [{ path: 'fileBase64', code: 'MEDIA_TYPE' }] },
    });
  });

  it('is the API 404 for a role without the permission', async () => {
    writeMockState({ role: 'OPERATOR' });
    expect((await upload(PNG, 'key_media_0004')).status).toBe(404);
  });
});
