import { createHash } from 'node:crypto';
import type { Clock } from '../../../common/clock/clock';
import { MediaService, type MediaStore } from '../media.service';
import { PNG_1X1 } from './media-fixtures';

// SA M-1 + L-1: the public read is served from memory once read, and a wrong extension never
// loads the bytes.

const bytes = Buffer.from(PNG_1X1, 'base64');
const SHA = createHash('sha256').update(bytes).digest('hex');
const OTHER = 'f'.repeat(64);

class FakeMediaStore implements MediaStore {
  readonly calls: string[] = [];
  readonly rows = new Map<string, { mime: string; bytes: Uint8Array }>([
    [SHA, { mime: 'image/png', bytes: new Uint8Array(bytes) }],
  ]);

  mimeOf(sha256: string) {
    this.calls.push(`mime:${sha256.slice(0, 4)}`);
    return Promise.resolve(this.rows.get(sha256)?.mime ?? null);
  }

  bytesOf(sha256: string) {
    this.calls.push(`bytes:${sha256.slice(0, 4)}`);
    return Promise.resolve(this.rows.get(sha256)?.bytes ?? null);
  }
}

function setup() {
  const time = { ms: Date.parse('2026-12-11T10:00:00.000Z') };
  const clock: Clock = { now: () => new Date(time.ms) };
  const store = new FakeMediaStore();
  return { store, time, service: new MediaService(store, clock) };
}

const notFound = (promise: Promise<unknown>) =>
  expect(promise).rejects.toMatchObject({ code: 'NOT_FOUND' });

describe('MediaService (D-105, SA M-1 / L-1)', () => {
  it('reads the type, then the bytes; the second read never touches the store', async () => {
    const { store, service } = setup();
    const first = await service.file(`${SHA}.png`);
    expect(first.mime).toBe('image/png');
    expect(Buffer.compare(first.bytes, bytes)).toBe(0);
    const second = await service.file(`${SHA}.png`);
    expect(Buffer.compare(second.bytes, bytes)).toBe(0);
    expect(store.calls).toEqual([`mime:${SHA.slice(0, 4)}`, `bytes:${SHA.slice(0, 4)}`]);
  });

  it('a wrong extension is 404 and never loads the bytes (L-1)', async () => {
    const { store, service } = setup();
    await notFound(service.file(`${SHA}.jpg`));
    expect(store.calls).toEqual([`mime:${SHA.slice(0, 4)}`]);
    // Once cached, a wrong extension is 404 from memory.
    await service.file(`${SHA}.png`);
    store.calls.length = 0;
    await notFound(service.file(`${SHA}.webp`));
    expect(store.calls).toEqual([]);
  });

  it('an unknown hash is 404, remembered for 60 s, then asked again', async () => {
    const { store, service, time } = setup();
    await notFound(service.file(`${OTHER}.png`));
    await notFound(service.file(`${OTHER}.webp`));
    expect(store.calls).toEqual(['mime:ffff']);
    time.ms += 60_000;
    await notFound(service.file(`${OTHER}.png`));
    expect(store.calls).toEqual(['mime:ffff', 'mime:ffff']);
  });

  it('a bad name is 404 without any read', async () => {
    const { store, service } = setup();
    for (const name of [`${SHA}.svg`, `${SHA.toUpperCase()}.png`, `${SHA}.png.png`, '..', 'x']) {
      await notFound(service.file(name));
    }
    expect(store.calls).toEqual([]);
  });

  it('concurrent first reads of one picture share one database read', async () => {
    const { store, service } = setup();
    const files = await Promise.all([1, 2, 3].map(() => service.file(`${SHA}.png`)));
    expect(files.every((file) => file.mime === 'image/png')).toBe(true);
    expect(store.calls).toEqual([`mime:${SHA.slice(0, 4)}`, `bytes:${SHA.slice(0, 4)}`]);
  });

  it('a stored type outside the three is never served', async () => {
    const { store, service } = setup();
    store.rows.set(OTHER, { mime: 'image/svg+xml', bytes: new Uint8Array([1]) });
    await notFound(service.file(`${OTHER}.png`));
    expect(store.calls).toEqual(['mime:ffff']);
  });
});
