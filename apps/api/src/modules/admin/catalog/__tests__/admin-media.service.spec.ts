import { createHash } from 'node:crypto';
import type { Clock } from '../../../../common/clock/clock';
import type { Db } from '../../../../infra/prisma/db';
import {
  HTML_AS_PNG,
  JPEG_1X1,
  PNG_1X1,
  SVG_WITH_SCRIPT,
  WEBP_LOSSLESS_1X1,
  pngHeader,
} from '../../../media/__tests__/media-fixtures';
import type {
  CatalogAudit,
  MediaInfo,
  MediaInsert,
  MediaWriteStore,
} from '../admin-catalog-write.repository';
import { AdminMediaService } from '../admin-media.service';
import { fakeTx, IDS, ownerActor, type AdminRowState } from './catalog-write.fake';
import { refusal } from './catalog-write.setup';

// D-105: the picture upload on an in-memory store (content-addressed by sha256).

class FakeMediaStore implements MediaWriteStore {
  readonly calls: string[] = [];
  readonly rows = new Map<string, MediaInsert>();
  readonly audits: CatalogAudit[] = [];
  admin: AdminRowState = { role: 'OWNER', isActive: true };

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    this.calls.push('begin');
    const result = await fn(fakeTx(this.admin));
    this.calls.push('commit');
    return result;
  }

  insertMedia(_tx: Db, data: MediaInsert) {
    this.calls.push('insert');
    if (this.rows.has(data.sha256)) return Promise.resolve(false);
    this.rows.set(data.sha256, data);
    return Promise.resolve(true);
  }

  mediaInfo(_db: Db, sha256: string): Promise<MediaInfo | null> {
    const row = this.rows.get(sha256);
    if (row === undefined) return Promise.resolve(null);
    const { bytes: _b, createdById: _c, ...info } = row;
    return Promise.resolve(info);
  }

  createAudit(_tx: Db, data: CatalogAudit) {
    this.calls.push('audit');
    this.audits.push(data);
    return Promise.resolve();
  }
}

const clock: Clock = { now: () => new Date('2026-11-22T10:00:00.000Z') };
const actor = () => ({ ...ownerActor(), permission: 'catalog.mediaUpload' as const });
const sha = (base64: string) =>
  createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');

function setup() {
  const store = new FakeMediaStore();
  return { store, service: new AdminMediaService(store, clock) };
}

describe('AdminMediaService (D-105)', () => {
  it.each([
    ['PNG', PNG_1X1, 'image/png', 'png'],
    ['JPEG', JPEG_1X1, 'image/jpeg', 'jpg'],
    ['WEBP', WEBP_LOSSLESS_1X1, 'image/webp', 'webp'],
  ])(
    'stores a %s by its sha256 and audits it in the same transaction',
    async (_n, file, mime, ext) => {
      const { store, service } = setup();
      const done = await service.upload(actor(), { fileBase64: file, reason: 'Yangi rasm' });
      const hash = sha(file);
      expect(done).toEqual({
        media: {
          sha256: hash,
          mime,
          width: 1,
          height: 1,
          sizeBytes: Buffer.from(file, 'base64').length,
          url: `/media/${hash}.${ext}`,
        },
        auditId: IDS.audit,
        applied: true,
      });
      expect(store.rows.get(hash)?.createdById).toBe(IDS.admin);
      expect(Buffer.from(store.rows.get(hash)?.bytes ?? [])).toEqual(Buffer.from(file, 'base64'));
      expect(store.calls).toEqual(['begin', 'insert', 'audit', 'commit']);
      expect(store.audits[0]).toMatchObject({
        id: IDS.audit,
        actorId: IDS.admin,
        action: 'MEDIA_UPLOAD',
        targetType: 'MediaAsset',
        targetId: hash,
        before: {},
        after: { sha256: hash, mime, adminRole: 'OWNER', sessionId: IDS.session },
        reason: 'Yangi rasm',
      });
    },
  );

  it('the same file again is the same row: nothing written, applied false, auditId null', async () => {
    const { store, service } = setup();
    await service.upload(actor(), { fileBase64: PNG_1X1 });
    const again = await service.upload(actor(), { fileBase64: PNG_1X1 });
    expect(again).toMatchObject({ auditId: null, applied: false, media: { sha256: sha(PNG_1X1) } });
    expect(store.rows.size).toBe(1);
    expect(store.audits).toHaveLength(1);
  });

  it.each([
    ['SVG with script', Buffer.from(SVG_WITH_SCRIPT).toString('base64'), 'MEDIA_TYPE'],
    ['HTML named .png', Buffer.from(HTML_AS_PNG).toString('base64'), 'MEDIA_TYPE'],
    ['a 5000 px wide PNG', pngHeader(5000, 10).toString('base64'), 'MEDIA_DIMENSIONS'],
    ['a 0 px high PNG', pngHeader(10, 0).toString('base64'), 'MEDIA_DIMENSIONS'],
    [
      'a JPEG without a size',
      Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'),
      'MEDIA_DIMENSIONS',
    ],
    ['more than 1 MiB', Buffer.alloc(1_048_577).toString('base64'), 'MEDIA_TOO_LARGE'],
  ])('refuses %s before any transaction', async (_name, fileBase64, code) => {
    const { store, service } = setup();
    const out = await refusal(service.upload(actor(), { fileBase64 }));
    expect(out).toEqual({
      code: 'VALIDATION_ERROR',
      details: { field: 'fileBase64', reason: code },
    });
    expect(store.calls).toEqual([]);
  });

  it('an admin no longer OWNER (re-read in the tx) gets 404 and nothing is stored', async () => {
    const { store, service } = setup();
    store.admin = { role: 'OPERATOR', isActive: true };
    expect((await refusal(service.upload(actor(), { fileBase64: PNG_1X1 }))).code).toBe(
      'NOT_FOUND',
    );
    expect(store.calls).not.toContain('insert');
  });
});
