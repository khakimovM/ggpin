import { createHash } from 'node:crypto';
import { describe, it } from 'vitest';
import { expectCheck, expectPrismaCode } from './check-helpers';
import { db } from './client';

// D-105: MediaAsset_format_check binds every stored catalog picture to the upload's own bounds
// (only PNG, JPEG, WEBP; a lower-case hex SHA-256; 1 B .. 1 MiB equal to the stored bytes; each
// side 1..4096 px), and the sha256 is unique (one file, one row).

const createAdmin = () =>
  db.adminUser.create({ data: { telegramId: 42n, name: 'a', role: 'OWNER' } });

function row(createdById: string, bytes = Buffer.from([1, 2, 3])) {
  return {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    mime: 'image/png',
    bytes: new Uint8Array(bytes),
    sizeBytes: bytes.length,
    width: 1,
    height: 1,
    createdById,
  };
}

describe('MediaAsset (D-105)', () => {
  it('accepts a picture inside the bounds, each type and the edges', async () => {
    const admin = await createAdmin();
    await db.mediaAsset.create({ data: row(admin.id) });
    await db.mediaAsset.create({
      data: { ...row(admin.id, Buffer.from([9])), mime: 'image/jpeg', width: 4096 },
    });
    await db.mediaAsset.create({
      data: { ...row(admin.id, Buffer.alloc(1_048_576, 7)), mime: 'image/webp', height: 4096 },
    });
  });

  it.each([
    ['an SVG', { mime: 'image/svg+xml' }],
    ['text/html', { mime: 'text/html' }],
    ['an upper-case hash', { sha256: 'A'.repeat(64) }],
    ['a short hash', { sha256: 'a'.repeat(63) }],
    ['a size that is not the byte length', { sizeBytes: 4 }],
    ['a zero size', { sizeBytes: 0 }],
    ['a zero width', { width: 0 }],
    ['a 4097 px height', { height: 4097 }],
  ])('refuses %s', async (_name, change) => {
    const admin = await createAdmin();
    await expectCheck(
      db.mediaAsset.create({ data: { ...row(admin.id), ...change } }),
      'MediaAsset_format_check',
    );
  });

  it('refuses more than 1 MiB (equal to the stored bytes) and empty bytes', async () => {
    const admin = await createAdmin();
    await expectCheck(
      db.mediaAsset.create({ data: row(admin.id, Buffer.alloc(1_048_577, 1)) }),
      'MediaAsset_format_check',
    );
    await expectCheck(
      db.mediaAsset.create({ data: { ...row(admin.id, Buffer.alloc(0)), sizeBytes: 0 } }),
      'MediaAsset_format_check',
    );
  });

  it('one hash is one row (unique sha256)', async () => {
    const admin = await createAdmin();
    await db.mediaAsset.create({ data: row(admin.id) });
    await expectPrismaCode(db.mediaAsset.create({ data: row(admin.id) }), 'P2002');
  });
});
