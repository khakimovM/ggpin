import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  AdminMediaUploadResponseSchema,
  AdminProductUpdateResponseSchema,
  MEDIA_DAILY_MAX_FILES,
} from '@repo/shared';
import {
  HTML_AS_PNG,
  JPEG_1X1,
  PNG_1X1,
  SVG_WITH_SCRIPT,
  WEBP_LOSSLESS_1X1,
  distinctPicture,
  pngHeader,
  pngWithTrailer,
} from '../../media/__tests__/media-fixtures';
import { catalogKit } from './admin-catalog-write.e2e-kit';
import { useAdminE2e } from './admin-e2e.harness';
import { adminWriteKit, dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// D-105: the catalog picture upload (`POST /admin/media`) and its public read
// (`GET /api/v1/media/<sha256>.<ext>`) on the real app and the *_test database.
const t = useAdminE2e();
const kit = adminWriteKit(t);
const cat = catalogKit(t, kit);

const shas = new Set<string>();
// Before the harness deletes this file's admins (MediaAsset.createdById restricts them).
t.onClose(() => t.db().mediaAsset.deleteMany({ where: { sha256: { in: [...shas] } } }));

/** A real picture with 16 random bytes inside it, so every test uploads a new file. */
function unique(base64: string): { fileBase64: string; bytes: Buffer; sha256: string } {
  const bytes = distinctPicture(base64);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  shas.add(sha256);
  return { fileBase64: bytes.toString('base64'), bytes, sha256 };
}

const upload = (who: Session, body: object, key: string | null = randomUUID()) =>
  cat.send(who, 'POST', 'media', body, key);
const read = (file: string) => t.request('GET', `/api/v1/media/${file}`);
const audits = (sha256: string) =>
  t.db().auditLog.findMany({ where: { action: 'MEDIA_UPLOAD', targetId: sha256 } });

describe('catalog pictures (D-105)', () => {
  let owner: Session;
  // A session per test: the admin write limit is 30 a minute per session (docs/04 «Limitlar»).
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });

  it.each([
    ['PNG', PNG_1X1, 'image/png', 'png'],
    ['JPEG', JPEG_1X1, 'image/jpeg', 'jpg'],
    ['WEBP', WEBP_LOSSLESS_1X1, 'image/webp', 'webp'],
  ])('OWNER uploads a %s; the site serves its bytes, immutable', async (_n, file, mime, ext) => {
    const picture = unique(file);
    const res = await upload(owner, { fileBase64: picture.fileBase64, reason: 'Katalog rasmi' });
    expect(res.statusCode).toBe(200);
    const done = AdminMediaUploadResponseSchema.parse(dataOf(res));
    expect(done).toMatchObject({
      applied: true,
      media: {
        sha256: picture.sha256,
        mime,
        width: 1,
        height: 1,
        sizeBytes: picture.bytes.length,
        url: `/media/${picture.sha256}.${ext}`,
      },
    });
    const [row, ...more] = await audits(picture.sha256);
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      id: done.auditId,
      actorType: 'ADMIN',
      actorId: owner.admin.id,
      targetType: 'MediaAsset',
      reason: 'Katalog rasmi',
      before: {},
    });
    expect(row?.after).toMatchObject({ sha256: picture.sha256, mime, adminRole: 'OWNER' });

    const got = await read(`${picture.sha256}.${ext}`);
    expect(got.statusCode).toBe(200);
    expect(got.rawPayload).toEqual(picture.bytes);
    expect(got.headers).toMatchObject({
      'content-type': mime,
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'content-disposition': 'inline',
      'cross-origin-resource-policy': 'same-site',
    });
    expect(got.headers['set-cookie']).toBeUndefined();
  });

  it('the same file again is one row: applied false; the key replays; another body is 409', async () => {
    const picture = unique(PNG_1X1);
    const key = randomUUID();
    const first = AdminMediaUploadResponseSchema.parse(
      dataOf(await upload(owner, { fileBase64: picture.fileBase64 }, key)),
    );
    expect(first.applied).toBe(true);

    const replay = await upload(owner, { fileBase64: picture.fileBase64 }, key);
    expect(dataOf(replay)).toMatchObject({ auditId: first.auditId, applied: false });
    const other = await upload(owner, { fileBase64: unique(PNG_1X1).fileBase64 }, key);
    expect(other.statusCode).toBe(409);
    expect(errorOf(other).code).toBe('IDEMPOTENCY_CONFLICT');

    // Another key, even another OWNER: the same picture, nothing written.
    const owner2 = await kit.session('OWNER');
    const twin = await upload(owner2, { fileBase64: picture.fileBase64 });
    expect(dataOf(twin)).toMatchObject({
      auditId: null,
      applied: false,
      media: { sha256: picture.sha256, url: first.media.url },
    });
    expect(await t.db().mediaAsset.count({ where: { sha256: picture.sha256 } })).toBe(1);
    expect(await audits(picture.sha256)).toHaveLength(1);
  });

  it('two twin uploads at once (two keys) are one row and one audit; both answer 200', async () => {
    const picture = unique(JPEG_1X1);
    const owner2 = await kit.session('OWNER');
    const [a, b] = await Promise.all([
      upload(owner, { fileBase64: picture.fileBase64 }),
      upload(owner2, { fileBase64: picture.fileBase64 }),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    const answers = [a, b].map((res) => AdminMediaUploadResponseSchema.parse(dataOf(res)));
    expect(answers.map((x) => x.applied).sort()).toEqual([false, true]);
    expect(answers.every((x) => x.media.sha256 === picture.sha256)).toBe(true);
    expect(await t.db().mediaAsset.count({ where: { sha256: picture.sha256 } })).toBe(1);
    const [row, ...more] = await audits(picture.sha256);
    expect(more).toEqual([]);
    expect(row?.id).toBe(answers.find((x) => x.applied)?.auditId);
  });

  it('HEAD of a picture: 200 with its headers and length, no body', async () => {
    const picture = unique(PNG_1X1);
    await upload(owner, { fileBase64: picture.fileBase64 });
    const res = await t.request('HEAD', `/api/v1/media/${picture.sha256}.png`);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.length).toBe(0);
    expect(res.headers).toMatchObject({
      'content-type': 'image/png',
      'content-length': String(picture.bytes.length),
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    });
    expect((await t.request('HEAD', `/api/v1/media/${'0'.repeat(64)}.png`)).statusCode).toBe(404);
  });

  it('the 201st new picture of the UTC day is MEDIA_DAILY_LIMIT; a twin still answers (SA L-3)', async () => {
    const stored = unique(WEBP_LOSSLESS_1X1);
    await upload(owner, { fileBase64: stored.fileBase64 });
    const dayStart = new Date(new Date().toISOString().slice(0, 10));
    const today = await t.db().mediaAsset.count({ where: { createdAt: { gte: dayStart } } });
    // Fill the day with tiny rows (the CHECKs allow 1 byte); they go before the harness's cleanup.
    const fill = Array.from({ length: Math.max(0, MEDIA_DAILY_MAX_FILES - today) }, () => {
      const bytes = randomBytes(1);
      const sha256 = randomBytes(32).toString('hex');
      shas.add(sha256);
      return {
        sha256,
        mime: 'image/png',
        bytes: new Uint8Array(bytes),
        sizeBytes: 1,
        width: 1,
        height: 1,
        createdById: owner.admin.id,
      };
    });
    await t.db().mediaAsset.createMany({ data: fill });
    try {
      const picture = unique(PNG_1X1);
      const res = await upload(owner, { fileBase64: picture.fileBase64 });
      expect(res.statusCode).toBe(400);
      expect(errorOf(res)).toEqual({
        code: 'VALIDATION_ERROR',
        details: [{ path: 'fileBase64', code: 'MEDIA_DAILY_LIMIT' }],
      });
      expect(await t.db().mediaAsset.count({ where: { sha256: picture.sha256 } })).toBe(0);
      expect(await audits(picture.sha256)).toEqual([]);
      const twin = await upload(owner, { fileBase64: stored.fileBase64 });
      expect(dataOf(twin)).toMatchObject({ applied: false, auditId: null });
    } finally {
      await t.db().mediaAsset.deleteMany({ where: { sha256: { in: fill.map((r) => r.sha256) } } });
    }
  });

  it.each([
    ['an SVG with script', Buffer.from(SVG_WITH_SCRIPT).toString('base64'), 'MEDIA_TYPE'],
    ['HTML sent as a picture', Buffer.from(HTML_AS_PNG).toString('base64'), 'MEDIA_TYPE'],
    ['a 5000 px wide PNG', pngHeader(5000, 10).toString('base64'), 'MEDIA_DIMENSIONS'],
    ['1 MiB + 1 byte', Buffer.alloc(1_048_577, 1).toString('base64'), 'MEDIA_TOO_LARGE'],
    ['a PNG with HTML after IEND', pngWithTrailer().toString('base64'), 'MEDIA_TYPE'],
  ])('refuses %s with 400 and stores nothing', async (_name, fileBase64, code) => {
    const before = await t.db().mediaAsset.count();
    const res = await upload(owner, { fileBase64 });
    expect(res.statusCode).toBe(400);
    expect(errorOf(res)).toEqual({
      code: 'VALIDATION_ERROR',
      details: [{ path: 'fileBase64', code }],
    });
    expect(await t.db().mediaAsset.count()).toBe(before);
  });

  it('shape refusals: not base64, a data: URL, an unknown field; a body above 1.5 MiB is 413', async () => {
    for (const body of [
      { fileBase64: 'not base64!' },
      { fileBase64: `data:image/png;base64,${PNG_1X1}` },
      { fileBase64: PNG_1X1, mime: 'image/png' },
    ]) {
      const res = await upload(owner, body);
      expect(res.statusCode).toBe(400);
      expect(errorOf(res).code).toBe('VALIDATION_ERROR');
    }
    const big = await upload(owner, { fileBase64: 'A'.repeat(1_700_000) });
    expect(big.statusCode).toBe(413);
    // The Idempotency-Key is required like on every admin write.
    expect((await upload(owner, { fileBase64: PNG_1X1 }, null)).statusCode).toBe(400);
  });

  it('OPERATOR and SUPPORT get 404 and nothing is written', async () => {
    const picture = unique(PNG_1X1);
    for (const role of ['OPERATOR', 'SUPPORT'] as const) {
      const who = await kit.session(role);
      expect((await upload(who, { fileBase64: picture.fileBase64 })).statusCode).toBe(404);
    }
    expect(await t.db().mediaAsset.count({ where: { sha256: picture.sha256 } })).toBe(0);
    expect(await audits(picture.sha256)).toEqual([]);
  });

  it('the read is 404 (no-store) for an unknown hash, another extension or a bad name', async () => {
    const picture = unique(PNG_1X1);
    await upload(owner, { fileBase64: picture.fileBase64 });
    for (const file of [
      `${'0'.repeat(64)}.png`,
      `${picture.sha256}.jpg`,
      `${picture.sha256}.svg`,
      `${picture.sha256.toUpperCase()}.png`,
      `${picture.sha256}`,
      'x.png',
    ]) {
      const res = await read(file);
      expect(res.statusCode).toBe(404);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-type']).toMatch(/^application\/json/);
    }
  });

  it('a product shows an uploaded picture; an unknown /media/ path is MEDIA_NOT_FOUND', async () => {
    const rows = await cat.product();
    const picture = unique(WEBP_LOSSLESS_1X1);
    const url = `/media/${picture.sha256}.webp`;
    const missing = await cat.patch(owner, `products/${rows.productId}`, { imageUrl: url });
    expect(missing.statusCode).toBe(400);
    expect(errorOf(missing).details).toEqual([{ path: 'imageUrl', code: 'MEDIA_NOT_FOUND' }]);

    await upload(owner, { fileBase64: picture.fileBase64 });
    const wrongType = `/media/${picture.sha256}.png`;
    const typed = await cat.patch(owner, `products/${rows.productId}`, { imageUrl: wrongType });
    expect(errorOf(typed).details).toEqual([{ path: 'imageUrl', code: 'MEDIA_NOT_FOUND' }]);

    const res = await cat.patch(owner, `products/${rows.productId}`, { imageUrl: url });
    expect(res.statusCode).toBe(200);
    expect(AdminProductUpdateResponseSchema.parse(dataOf(res)).product.imageUrl).toBe(url);
  });
});
