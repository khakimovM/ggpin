// Store banners of the dev mock (docs/04 «Bannerlar»), reads and writes in one place. Like the
// API: every role reads; OWNER creates, edits and deletes; at most BANNER_MAX_COUNT banners
// (`BANNER_LIMIT` at path `banner`); a picture must be an upload (`MEDIA_NOT_FOUND`); an edit that
// changes nothing writes nothing (`applied: false`, no audit row).
import {
  AdminBannerBodySchema,
  AdminBannerDeleteBodySchema,
  AdminBannerDeleteResponseSchema,
  AdminBannerResponseSchema,
  AdminBannerSchema,
  BANNER_MAX_COUNT,
  mediaPathOf,
  type AdminBanner,
  type AdminBannerBody,
} from '@repo/shared';
import { mid } from './data-common';
import { BANNER_FIXTURES } from './fixtures-banners';
import { readJournal, type Journal } from './mock-journal';
import { readMockState } from './mock-state';
import { fail, ok, type MockReply, type MockRoute } from './router';
import { fieldError, writeRoute, type WriteContext } from './write-kit';

const byOrder = (a: AdminBanner, b: AdminBanner) =>
  a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);

/** The banners as the API lists them: fixtures overlaid with the journal, in `sortOrder`. */
export function storedBanners(journal: Journal = readJournal()): AdminBanner[] {
  const fixtures = readMockState().scenario === 'empty' ? [] : BANNER_FIXTURES;
  const byId = new Map<string, AdminBanner>(fixtures.map((one) => [one.id, one]));
  for (const [id, record] of Object.entries(journal.banners.records)) {
    byId.set(id, AdminBannerSchema.parse(record));
  }
  for (const id of journal.banners.deleted) byId.delete(id);
  return [...byId.values()].sort(byOrder);
}

function imageOf(sha: string | null, journal: Journal): AdminBanner['image'] | 'unknown' {
  if (sha === null) return null;
  const fixture = storedBanners(journal).find((one) => one.image?.sha256 === sha)?.image;
  if (fixture) return fixture;
  const uploaded = journal.audit.some(
    (row) => row.action === 'MEDIA_UPLOAD' && row.targetId === sha,
  );
  // The mock keeps no picture types: an upload is shown as a PNG path.
  return uploaded
    ? { sha256: sha, mime: 'image/png', url: mediaPathOf(sha, 'image/png') }
    : 'unknown';
}

type Fields = Omit<AdminBanner, 'id' | 'createdAt' | 'updatedAt'>;

function fieldsOf(body: AdminBannerBody, image: AdminBanner['image']): Fields {
  return {
    titleUz: body.titleUz,
    titleRu: body.titleRu,
    textUz: body.textUz,
    textRu: body.textRu,
    button: body.button,
    image,
    icon: body.icon,
    theme: body.theme,
    sortOrder: body.sortOrder,
    isActive: body.isActive,
  };
}

type Action = 'BANNER_CREATE' | 'BANNER_UPDATE' | 'BANNER_DELETE';

function audit(context: WriteContext<AdminBannerBody | object>, id: string, action: Action) {
  const reason = 'reason' in context.body ? context.body.reason : undefined;
  context.audit({
    action,
    targetType: 'Banner',
    targetId: id,
    reason: typeof reason === 'string' ? reason : null,
  });
}

function saved(context: WriteContext<AdminBannerBody>, next: AdminBanner, action: Action) {
  context.journal.banners.records[next.id] = next;
  audit(context, next.id, action);
  return ok({ banner: next, auditId: context.auditId, applied: true });
}

/** The banner of `:id`, or null. */
function current(context: WriteContext<object>): AdminBanner | null {
  return storedBanners(context.journal).find((one) => one.id === context.params.id) ?? null;
}

const same = (a: Fields, b: Fields) => JSON.stringify(a) === JSON.stringify(b);

function create(context: WriteContext<AdminBannerBody>): MockReply {
  const all = storedBanners(context.journal);
  if (all.length >= BANNER_MAX_COUNT) return fieldError('banner', 'BANNER_LIMIT');
  const image = imageOf(context.body.imageSha256, context.journal);
  if (image === 'unknown') return fieldError('imageSha256', 'MEDIA_NOT_FOUND');
  const now = context.now.toISOString();
  // Numbered by the creates ever audited (rows are never removed), so a deleted id is never reused.
  const created = context.journal.audit.filter((row) => row.action === 'BANNER_CREATE').length;
  const next: AdminBanner = {
    id: mid('bnr', 100 + created),
    ...fieldsOf(context.body, image),
    createdAt: now,
    updatedAt: now,
  };
  return saved(context, next, 'BANNER_CREATE');
}

function update(context: WriteContext<AdminBannerBody>): MockReply {
  const target = current(context);
  if (target === null) return fail('NOT_FOUND');
  const image = imageOf(context.body.imageSha256, context.journal);
  if (image === 'unknown') return fieldError('imageSha256', 'MEDIA_NOT_FOUND');
  const fields = fieldsOf(context.body, image);
  const { id: _id, createdAt: _c, updatedAt: _u, ...before } = target;
  if (same(before, fields)) return ok({ banner: target, auditId: null, applied: false });
  return saved(
    context,
    { ...target, ...fields, updatedAt: context.now.toISOString() },
    'BANNER_UPDATE',
  );
}

function remove(context: WriteContext<object>): MockReply {
  const target = current(context);
  if (target === null) return fail('NOT_FOUND');
  delete context.journal.banners.records[target.id];
  context.journal.banners.deleted.push(target.id);
  audit(context, target.id, 'BANNER_DELETE');
  return ok({ id: target.id, auditId: context.auditId, applied: true });
}

const get = (pattern: string, handler: MockRoute['handler']): MockRoute => ({
  method: 'GET',
  pattern,
  permission: 'banners.read',
  handler,
});

export const bannerReadRoutes: readonly MockRoute[] = [
  get('/admin/banners', () => ok(storedBanners())),
  get('/admin/banners/:id', ({ params }) => {
    const found = storedBanners().find((one) => one.id === params.id);
    return found ? ok(found) : fail('NOT_FOUND');
  }),
];

export const bannerWriteRoutes: readonly MockRoute[] = [
  writeRoute({
    pattern: '/admin/banners',
    permission: 'banners.create',
    body: AdminBannerBodySchema,
    response: AdminBannerResponseSchema,
    run: create,
  }),
  {
    ...writeRoute({
      pattern: '/admin/banners/:id',
      permission: 'banners.update',
      body: AdminBannerBodySchema,
      response: AdminBannerResponseSchema,
      run: update,
    }),
    method: 'PATCH',
  },
  writeRoute({
    pattern: '/admin/banners/:id/delete',
    permission: 'banners.delete',
    body: AdminBannerDeleteBodySchema,
    response: AdminBannerDeleteResponseSchema,
    run: remove,
  }),
];
