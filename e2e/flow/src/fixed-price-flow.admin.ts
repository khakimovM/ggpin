import { createHash, randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import {
  AdminSkuResponseSchema,
  CSRF_HEADER,
  QUEUES,
  adminSessionCookieName,
  tashkentDayKey,
  type AdminOtpAnswer,
} from '@repo/shared';
import type { Queue } from 'bullmq';
import { nextTestTelegramId } from '../../../apps/api/src/config/__tests__/test-telegram-id';
import { maskTelegramId } from '../../../apps/api/src/modules/admin/admins/admin-allowlist';
import { codeIn } from '../../../apps/api/src/common/admin/owner-otp/__tests__/owner-otp.testing';
import { AdminLoginService } from '../../../apps/api/src/modules/admin/auth/admin-login.service';
import {
  adminOtpJobId,
  adminOtpKey,
  adminOtpQuotaKey,
} from '../../../apps/api/src/modules/admin/confirm/admin-otp.keys';
import {
  adminAnonymousLimitKey,
  adminCodeRefusedLogKey,
  adminSessionLimitKey,
  adminWriteLimitKey,
} from '../../../apps/api/src/modules/admin/common/admin-throttle';
import type { PaymentsE2e } from '../../../apps/api/src/modules/payments/__tests__/payments-e2e.helpers';

// D-87 flow e2e: the OWNER of the admin panel in the SAME app as the store (usePaymentsE2e), so a
// fixed price is set exactly as the owner sets it: the real admin login (start -> bot code ->
// verify, the session cookie) and `PATCH /admin/skus/:id` with the SPA's headers and an
// Idempotency-Key. Its Telegram id must be in the app's ADMIN_TELEGRAM_IDS: `ownerTelegramId()` is
// called before the app is built and its value passed in the env. Cleans what it made: the session
// and admin rows, their Redis limit keys and the login notices. AuditLog rows stay (append-only).

const ADMIN_API = '/api/v1/admin';
type AdminSkuResponse = ReturnType<typeof AdminSkuResponseSchema.parse>;
/** A /16 of its own: no other flow suite uses 10.251.x.y. */
const IP_PREFIX = '10.251';

export const ownerTelegramId = (): bigint => BigInt(nextTestTelegramId());

export function flowOwner(e2e: PaymentsE2e, telegramId: bigint) {
  let ipSeq = 0;
  const ips = new Set<string>();
  const nonces = new Set<string>();
  let adminId: string | null = null;
  let cookie: string | null = null;
  const challenges = new Set<string>();
  const outbox = () => e2e.app().get<Queue>(getQueueToken(QUEUES.TG_OUTBOX));

  const nextIp = (): string => {
    ipSeq += 1;
    const ip = `${IP_PREFIX}.${String(Math.floor(ipSeq / 250) % 256)}.${String((ipSeq % 250) + 1)}`;
    ips.add(ip);
    return ip;
  };
  const spa = (extra: Record<string, string> = {}) => ({
    origin: e2e.env.ADMIN_URL,
    'sec-fetch-site': 'same-site',
    'sec-fetch-mode': 'cors',
    [CSRF_HEADER]: 'e2e',
    ...extra,
  });
  const inject = (method: 'GET' | 'POST' | 'PATCH', url: string, headers: object, body?: object) =>
    e2e.app().inject({
      method,
      url,
      headers: { ...headers },
      remoteAddress: nextIp(),
      ...(body === undefined ? {} : { payload: body }),
    });

  /** An active OWNER on the allowlist, signed in through the real login routes. */
  async function login(): Promise<void> {
    const admin = await e2e.db().adminUser.create({
      data: { telegramId, name: 'E2E flow OWNER', role: 'OWNER', isActive: true },
    });
    adminId = admin.id;
    const start = await inject('POST', `${ADMIN_API}/auth/start`, spa(), {});
    expect(start.statusCode).toBe(200);
    const { nonce } = start.json<{ data: { nonce: string } }>().data;
    nonces.add(nonce);
    const issued = await e2e
      .app()
      .get(AdminLoginService)
      .issueCode({ nonce, telegramId, now: new Date() });
    if (!issued.ok) throw new Error(`issueCode refused: ${issued.reason}`);
    const res = await inject('POST', `${ADMIN_API}/auth/verify`, spa(), {
      nonce,
      code: issued.code,
    });
    expect(res.statusCode).toBe(200);
    const name = adminSessionCookieName(e2e.env.NODE_ENV);
    const raw = res.headers['set-cookie'];
    const lines = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
    const token = lines.find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
    const value = token?.split(';')[0] ?? '';
    if (value === '') throw new Error('admin login set no session cookie');
    cookie = `${name}=${value}`;
  }

  /**
   * K15 A-3: a price change needs the owner's step-up code, as the SPA gets it: `POST
   * /admin/confirmations` with the same price field, then the code from the bot message (the
   * outbox job). No code when the server says the price does not change (OTP_NOT_REQUIRED).
   */
  async function priceCode(
    skuId: string,
    fixedPriceTiyin: string | null,
  ): Promise<AdminOtpAnswer | null> {
    if (cookie === null) throw new Error('the owner is not signed in');
    const res = await inject('POST', `${ADMIN_API}/confirmations`, spa({ cookie }), {
      action: 'catalog.skuUpdate',
      targetId: skuId,
      fixedPriceTiyin,
    });
    if (res.statusCode === 400) return null;
    expect(res.statusCode).toBe(201);
    const { challengeId } = res.json<{ data: { challengeId: string } }>().data;
    challenges.add(challengeId);
    const job = await outbox().getJob(adminOtpJobId(challengeId));
    const data: unknown = job?.data;
    const text = typeof data === 'object' && data !== null && 'text' in data ? data.text : '';
    await job?.remove();
    return { challengeId, code: codeIn(typeof text === 'string' ? text : '') };
  }

  /** `PATCH /admin/skus/:id { fixedPriceTiyin }` as the owner: 200 and the parsed answer. */
  async function setFixedPrice(skuId: string, fixed: bigint | null): Promise<AdminSkuResponse> {
    if (cookie === null) throw new Error('the owner is not signed in');
    const fixedPriceTiyin = fixed === null ? null : fixed.toString();
    const otp = await priceCode(skuId, fixedPriceTiyin);
    const res = await inject(
      'PATCH',
      `${ADMIN_API}/skus/${skuId}`,
      spa({ cookie, 'idempotency-key': randomUUID() }),
      { fixedPriceTiyin, ...(otp === null ? {} : { otp }) },
    );
    expect(res.statusCode).toBe(200);
    const answer = AdminSkuResponseSchema.parse(res.json<{ data: unknown }>().data);
    expect(answer.sku.fixedPriceTiyin).toBe(fixed === null ? null : fixed.toString());
    return answer;
  }

  /** The SKU_UPDATE audit rows of a pack written by this owner, oldest first. */
  const audits = (skuId: string) =>
    e2e.db().auditLog.findMany({
      where: { action: 'SKU_UPDATE', targetId: skuId, actorId: adminId ?? '' },
      orderBy: { createdAt: 'asc' },
      select: { before: true, after: true },
    });

  /** Run while the app lives (before usePaymentsE2e's afterAll closes it). */
  async function close(): Promise<void> {
    if (adminId === null) return;
    const db = e2e.db();
    const sessions = await db.adminSession.findMany({ where: { adminId }, select: { id: true } });
    for (const { id } of sessions)
      await outbox()
        .remove(`adminlogin-${id}`)
        .catch(() => 0);
    for (const id of challenges)
      await outbox()
        .remove(adminOtpJobId(id))
        .catch(() => 0);
    const keys = [
      ...[...challenges].map(adminOtpKey),
      adminOtpQuotaKey(adminId, tashkentDayKey(new Date())),
      ...[...ips].map(adminAnonymousLimitKey),
      ...sessions.flatMap(({ id }) => [adminSessionLimitKey(id), adminWriteLimitKey(id)]),
      ...[...nonces].map((n) => `adm:login-origin:${createHash('sha256').update(n).digest('hex')}`),
      adminCodeRefusedLogKey(maskTelegramId(telegramId)),
    ];
    await e2e.redis().del(...keys);
    await db.loginRequest.deleteMany({ where: { nonce: { in: [...nonces] } } });
    await db.adminSession.deleteMany({ where: { adminId } });
    await db.adminUser.delete({ where: { id: adminId } });
  }

  return { login, setFixedPrice, audits, close };
}
