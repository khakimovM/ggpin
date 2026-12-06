import type { AdminUser } from '@repo/db';
import type { TgOutboxJob } from '@repo/shared';
import type { AppConfig } from '../../../../config/config.module';
import type { TgOutboxEnqueuer } from '../../../notifications/tg-outbox.enqueuer';
import type { UsersService } from '../../../users/users.service';
import { AdminLoginNoticeService } from '../admin-login-notice.service';

// 9B-M3 (Q8): the owners' adminLogin alert names the admin's role in words ("Ega / Operator /
// Yordamchi"), never the enum; the name is HTML-escaped once (owner alerts are uz, D-53).

const OWNER_CHAT = '7001';
const NOW = new Date('2030-01-01T09:00:00.000Z');

function setup() {
  const jobs: { id: string; job: TgOutboxJob }[] = [];
  const outbox = {
    enqueue: (id: string, job: TgOutboxJob) => {
      jobs.push({ id, job });
      return Promise.resolve();
    },
  };
  const users = { findByTelegramId: () => Promise.resolve(null) };
  const config: Pick<AppConfig, 'OWNER_ALERT_CHAT_ID'> = { OWNER_ALERT_CHAT_ID: OWNER_CHAT };
  const service = new AdminLoginNoticeService(
    outbox as unknown as TgOutboxEnqueuer,
    users as unknown as UsersService,
    config,
  );
  const alertText = async (admin: Pick<AdminUser, 'name' | 'role'>): Promise<string> => {
    await service.loggedIn({
      admin: { id: 'adm1', telegramId: 5_550_001_234n, ...admin } as AdminUser,
      sessionId: 'ses1',
      ip: null,
      userAgent: null,
      now: NOW,
    });
    const alert = jobs.find((j) => j.id.startsWith('alert-adminLogin-'));
    return alert?.job.text ?? '';
  };
  return { alertText, jobs };
}

describe('AdminLoginNoticeService: adminLogin alert (Q8)', () => {
  it.each([
    ['OWNER', 'Ega'],
    ['OPERATOR', 'Operator'],
    ['SUPPORT', 'Yordamchi'],
  ] as const)('%s is named "%s"', async (role, word) => {
    const text = await setup().alertText({ name: 'Aziz', role });
    expect(text.split('\n')[0]).toBe(`🛡 Admin paneliga kirish: Aziz (${word})`);
    expect(text).not.toContain(role); // case-sensitive: "Operator" is not "OPERATOR"
  });

  it('HTML-escapes the admin name once', async () => {
    const text = await setup().alertText({ name: '<b>&', role: 'OWNER' });
    expect(text.split('\n')[0]).toBe('🛡 Admin paneliga kirish: &lt;b&gt;&amp; (Ega)');
  });
});
