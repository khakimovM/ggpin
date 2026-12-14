import type { AdminBannerBody } from '@repo/shared';
import type { Db } from '../../../../infra/prisma/db';
import { fakeTx, type AdminRowState } from '../../catalog/__tests__/catalog-write.fake';
import type {
  AdminBannerSource,
  BannerAudit,
  BannerData,
  BannerStore,
} from '../admin-banner.repository';

// An in-memory BannerStore for the service unit tests: the rows, the uploaded pictures, the audit
// rows and a log of every call (the locks come first). A transaction that throws rolls back.

// The instant fakeTx's admin session was opened (catalog-write.fake.ts): within its life.
export const NOW = new Date('2026-11-22T10:00:00.000Z');
const SHA_KNOWN = 'c'.repeat(64);
export { SHA_KNOWN };

export const BODY: AdminBannerBody = {
  titleUz: 'Yangi aksiya',
  titleRu: 'Новая акция',
  textUz: 'Faqat bugun',
  textRu: 'Только сегодня',
  button: { textUz: 'Ochish', textRu: 'Открыть', href: '/store' },
  imageSha256: null,
  icon: 'star',
  theme: 'accent',
  sortOrder: 5,
  isActive: true,
};

export class FakeBannerStore implements BannerStore {
  rows = new Map<string, AdminBannerSource>();
  audits: BannerAudit[] = [];
  calls: string[] = [];
  media = new Set<string>([SHA_KNOWN]);
  admin: AdminRowState = { role: 'OWNER', isActive: true };
  private next = 1;

  seed(id: string, data: BannerData): void {
    this.rows.set(id, this.source(id, data));
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const rows = new Map(this.rows);
    const audits = [...this.audits];
    this.calls.push('begin');
    try {
      const result = await fn(fakeTx(this.admin));
      this.calls.push('commit');
      return result;
    } catch (error) {
      this.rows = rows;
      this.audits = audits;
      this.calls.push('rollback');
      throw error;
    }
  }

  client(): Db {
    return fakeTx(this.admin);
  }

  lock(_tx: Db, id: string): Promise<boolean> {
    this.calls.push('lock');
    return Promise.resolve(this.rows.has(id));
  }

  lockCreates(): Promise<void> {
    this.calls.push('lockCreates');
    return Promise.resolve();
  }

  find(_db: Db, id: string): Promise<AdminBannerSource | null> {
    return Promise.resolve(this.rows.get(id) ?? null);
  }

  list(): Promise<AdminBannerSource[]> {
    return Promise.resolve(
      [...this.rows.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id)),
    );
  }

  count(): Promise<number> {
    return Promise.resolve(this.rows.size);
  }

  mediaExists(_db: Db, sha256: string): Promise<boolean> {
    return Promise.resolve(this.media.has(sha256));
  }

  /** The fake keeps no picture types: an upload is a PNG. */
  mediaMime(_db: Db, sha256: string): Promise<string | null> {
    return Promise.resolve(this.media.has(sha256) ? 'image/png' : null);
  }

  create(_tx: Db, data: BannerData): Promise<string> {
    this.calls.push('write');
    const id = `cmbanner${String(this.next++).padStart(17, '0')}`;
    this.rows.set(id, this.source(id, data));
    return Promise.resolve(id);
  }

  update(_tx: Db, id: string, data: BannerData): Promise<void> {
    this.calls.push('write');
    const row = this.rows.get(id);
    if (row === undefined) throw new Error('no row');
    this.rows.set(id, { ...this.source(id, data), createdAt: row.createdAt });
    return Promise.resolve();
  }

  delete(_tx: Db, id: string): Promise<void> {
    this.calls.push('delete');
    this.rows.delete(id);
    return Promise.resolve();
  }

  createAudit(_tx: Db, data: BannerAudit): Promise<void> {
    this.calls.push('audit');
    this.audits.push(data);
    return Promise.resolve();
  }

  private source(id: string, data: BannerData): AdminBannerSource {
    return {
      id,
      ...data,
      image: data.imageSha256 === null ? null : { mime: 'image/png' },
      createdAt: NOW,
      updatedAt: NOW,
    };
  }
}
