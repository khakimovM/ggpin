import type { AdminUser } from '@repo/db';
import { ADMIN_USER_AGENT_MAX_CHARS } from '../auth/admin-session.service';
import { ADMIN_BASE, setCookies } from './admin-e2e.api';
import { useAdminE2e } from './admin-e2e.harness';

const ADMINS = '/api/v1/admin/admins';

type Row = Record<string, unknown>;

// p9 S10a: the admin login stores the client's User-Agent on its AdminSession (truncated to 512
// chars, empty -> null) and the owner's session list returns it (docs/04 «Adminlar»).
describe('admin session User-Agent (real app)', () => {
  const t = useAdminE2e();

  /** Signs `admin` in sending `userAgent` on the verify call; returns the session id. */
  async function loginWith(admin: AdminUser, userAgent: string): Promise<string> {
    // The fake clock gives two logins the same createdAt, so the new session is found by id.
    const before = await t.db().adminSession.findMany({
      where: { adminId: admin.id },
      select: { id: true },
    });
    const known = new Set(before.map((row) => row.id));
    const nonce = await t.start();
    const issued = await t.issue(nonce, admin.telegramId);
    if (!issued.ok) throw new Error(`issueCode refused: ${issued.reason}`);
    const res = await t.request(
      'POST',
      `${ADMIN_BASE}/verify`,
      t.spa({ 'user-agent': userAgent }),
      undefined,
      { nonce, code: issued.code },
    );
    expect(res.statusCode).toBe(200);
    expect(setCookies(res).some((c) => c.startsWith(`${t.cookieName}=`))).toBe(true);
    const after = await t.db().adminSession.findMany({
      where: { adminId: admin.id },
      select: { id: true },
    });
    const opened = after.filter((row) => !known.has(row.id));
    expect(opened).toHaveLength(1);
    const [row] = opened;
    if (row === undefined) throw new Error('the login opened no session');
    return row.id;
  }

  async function listedSessions(ownerCookie: string, adminId: string): Promise<Row[]> {
    const res = await t.request(
      'GET',
      `${ADMINS}/${adminId}/sessions`,
      t.spa({ cookie: ownerCookie }),
    );
    expect(res.statusCode).toBe(200);
    const body = res.json<{ data: Row[] }>();
    return body.data;
  }

  it('a User-Agent over 512 chars is stored and listed as its first 512 chars', async () => {
    const owner = (await t.login(await t.newAdmin('OWNER'))).cookie;
    const target = await t.newAdmin('SUPPORT');
    const long = `Mozilla/5.0 ${'x'.repeat(700)}`;
    const id = await loginWith(target, long);

    const stored = await t.db().adminSession.findUniqueOrThrow({ where: { id } });
    expect(stored.userAgent).toBe(long.slice(0, ADMIN_USER_AGENT_MAX_CHARS));
    expect(stored.userAgent?.length).toBe(512);

    const listed = (await listedSessions(owner, target.id)).find((s) => s['id'] === id);
    expect(listed?.['userAgent']).toBe(long.slice(0, 512));
  });

  it('a short User-Agent is kept verbatim; an exactly-512 one is not cut', async () => {
    const owner = (await t.login(await t.newAdmin('OWNER'))).cookie;
    const target = await t.newAdmin('OPERATOR');
    const short = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0';
    const exact = 'y'.repeat(512);
    const shortId = await loginWith(target, short);
    const exactId = await loginWith(target, exact);

    const list = await listedSessions(owner, target.id);
    expect(list.find((s) => s['id'] === shortId)?.['userAgent']).toBe(short);
    expect(list.find((s) => s['id'] === exactId)?.['userAgent']).toBe(exact);
  });

  it('an empty User-Agent header is stored and listed as null', async () => {
    const owner = (await t.login(await t.newAdmin('OWNER'))).cookie;
    const target = await t.newAdmin('SUPPORT');
    const id = await loginWith(target, '');

    expect((await t.db().adminSession.findUniqueOrThrow({ where: { id } })).userAgent).toBeNull();
    const listed = (await listedSessions(owner, target.id)).find((s) => s['id'] === id);
    expect(listed).toBeDefined();
    expect(listed?.['userAgent']).toBeNull();
  });
});
