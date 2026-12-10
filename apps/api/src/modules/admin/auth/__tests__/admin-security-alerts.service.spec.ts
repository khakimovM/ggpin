import type { AdminUser } from '@repo/db';
import type { TgOutboxJob } from '@repo/shared';
import type { AppConfig } from '../../../../config/config.module';
import type { TgOutboxEnqueuer } from '../../../notifications/tg-outbox.enqueuer';
import type { UsersService } from '../../../users/users.service';
import { AdminSecurityAlertsService, alertRefDigest } from '../admin-security-alerts.service';

const OWNER_CHATS = ['7001', '7002'];
const NOW = new Date('2030-01-01T09:00:00.000Z');
const TID = 5_550_001_234n;
const ADMIN = { id: 'adm1', telegramId: TID, name: 'Aziz', role: 'OPERATOR' } as AdminUser;
const CLIENT = { ip: '203.0.113.77', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/140.0' };

function setup(opts: { failChat?: string; botBlocked?: boolean } = {}) {
  const jobs: { id: string; job: TgOutboxJob }[] = [];
  const outbox = {
    enqueue: (id: string, job: TgOutboxJob) => {
      if (job.chatId === opts.failChat) return Promise.reject(new Error('redis down'));
      jobs.push({ id, job });
      return Promise.resolve();
    },
  };
  const user = opts.botBlocked === true ? { locale: 'ru', botBlockedAt: NOW } : null;
  const users = { findByTelegramId: () => Promise.resolve(user) };
  const config: Pick<AppConfig, 'OWNER_ALERT_CHAT_ID'> = {
    OWNER_ALERT_CHAT_ID: OWNER_CHATS.join(','),
  };
  const service = new AdminSecurityAlertsService(
    outbox as unknown as TgOutboxEnqueuer,
    users as unknown as UsersService,
    config,
  );
  return { service, jobs };
}

describe('AdminSecurityAlertsService (K15)', () => {
  it('code exhausted: one job per owner chat, id names the login request', async () => {
    const { service, jobs } = setup();
    await service.codeExhausted('lr1', TID, ADMIN, 5, CLIENT, NOW);
    expect(jobs.map((j) => j.id)).toEqual(
      OWNER_CHATS.map((chat) => `alert-adminCodeExhausted-lr1-${chat}`),
    );
    expect(jobs.map((j) => j.job.chatId)).toEqual(OWNER_CHATS);
  });

  it('never carries the raw address, the raw User-Agent or the full Telegram id', async () => {
    const { service, jobs } = setup();
    await service.codeExhausted('lr1', TID, ADMIN, 5, CLIENT, NOW);
    await service.sessionNewIp('ses1', ADMIN, '198.51.100.x', CLIENT, NOW);
    await service.sessionUaChanged('ses1', ADMIN, CLIENT.userAgent, CLIENT, NOW);
    for (const { job } of jobs) {
      const text = JSON.stringify({ text: job.text, replyMarkup: job.replyMarkup });
      expect(text).not.toContain(CLIENT.ip);
      expect(text).not.toContain(CLIENT.userAgent);
      expect(text).not.toContain(TID.toString().slice(2, -2));
    }
  });

  it('lock and quota ids are stable per admin and window (a retry queues nothing new)', async () => {
    const { service, jobs } = setup();
    await service.loginLocked(TID, ADMIN, 10, 30, '1893490000', NOW);
    await service.codeQuotaExhausted(ADMIN, '3155', NOW);
    const ref = alertRefDigest(TID.toString());
    expect(ref).not.toContain(TID.toString());
    expect(jobs.map((j) => j.id)).toEqual([
      ...OWNER_CHATS.map((c) => `alert-adminLoginLocked-${ref}_1893490000-${c}`),
      ...OWNER_CHATS.map((c) => `alert-adminCodeQuota-${ref}_3155-${c}`),
    ]);
  });

  it('new address: owners per chat and the admin with the end-session button', async () => {
    const { service, jobs } = setup();
    await service.sessionNewIp('ses1', ADMIN, '198.51.100.x', CLIENT, NOW);
    const ref = `ses1_${alertRefDigest('203.0.113.x')}`;
    expect(jobs.map((j) => j.id)).toEqual([
      ...OWNER_CHATS.map((c) => `alert-adminSessionNewIp-${ref}-${c}`),
      `adminnewip-${ref}`,
    ]);
    const own = jobs[jobs.length - 1]?.job;
    expect(own?.chatId).toBe(TID.toString());
    expect(JSON.stringify(own?.replyMarkup)).toContain('ae:ses1');
  });

  it('an admin who blocked the bot gets nothing; the owners still do', async () => {
    const { service, jobs } = setup({ botBlocked: true });
    await service.sessionNewIp('ses1', ADMIN, '198.51.100.x', CLIENT, NOW);
    expect(jobs.map((j) => j.job.chatId)).toEqual(OWNER_CHATS);
  });

  it('one chat failing to queue does not silence the others', async () => {
    const { service, jobs } = setup({ failChat: '7001' });
    await service.sessionUaChanged('ses1', ADMIN, null, CLIENT, NOW);
    expect(jobs.map((j) => j.id)).toEqual(['alert-adminSessionUaChanged-ses1-7002']);
  });

  it('an unknown admin row still alerts, with the masked id only', async () => {
    const { service, jobs } = setup();
    await service.codeExhausted('lr2', TID, null, 5, { ip: null, userAgent: null }, NOW);
    expect(jobs).toHaveLength(OWNER_CHATS.length);
  });
});
