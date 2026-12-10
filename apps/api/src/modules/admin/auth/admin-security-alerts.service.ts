import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AdminUser } from '@repo/db';
import {
  BRAND,
  ownerAlertChatIds,
  tgOutboxJobId,
  type Locale,
  type TgOutboxJob,
} from '@repo/shared';
import { adminRoleText } from '../../../common/i18n/admin-role-text';
import { translateLenient, type TranslateParams } from '../../../common/i18n/translate';
import { APP_CONFIG, type AppConfig } from '../../../config/config.module';
import { deviceLabel } from '../../auth/device-label';
import { maskIp } from '../../auth/mask-ip';
import { formatTime } from '../../auth/new-login-notice.service';
import { TgOutboxEnqueuer } from '../../notifications/tg-outbox.enqueuer';
import { UsersService } from '../../users/users.service';
import { maskTelegramId } from '../admins/admin-allowlist';
import { adminSessionEndCallbackData } from './admin-callbacks';

const NO_VALUE = '–';
const OWNER_LOCALE: Locale = 'uz';

/** The admin an alert is about; null when the Telegram id has no AdminUser row. */
export type AlertAdmin = Pick<AdminUser, 'name' | 'role' | 'telegramId'>;

/** The request that made the alert: masked and labelled here, never stored raw in the job. */
export interface AlertClient {
  readonly ip: string | null;
  readonly userAgent: string | null;
}

/** A short, stable, ':'-free id part (outbox job ids): never the raw value itself. */
export function alertRefDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/**
 * The owner alerts of the admin login and session guards (K15, 2026-12-10: the panel is reachable
 * from the internet). Each one goes to every OWNER_ALERT_CHAT_ID through the tg-outbox (BullMQ,
 * the same durable path as `adminLogin` and `adminAction`), with a job id that names the event,
 * so a retried caller queues it once. Texts are Uzbek (owner alerts, D-53); the new-address
 * message to the admin follows the admin's bot locale.
 *
 * SECURITY: the texts carry the admin's name and role, the masked Telegram id, the masked
 * address, a device label from a fixed list and the time. Never the code, the nonce, the token or
 * the raw User-Agent (outbox jobs stay in Redis for days). translate() escapes every value.
 *
 * Catalog keys (packages/i18n, added by the i18n owner): `alerts.adminCodeExhausted`,
 * `alerts.adminLoginLocked`, `alerts.adminCodeQuota`, `alerts.adminSessionNewIp`,
 * `alerts.adminSessionUaChanged`, `alerts.adminLoginFlood`, `bot.admin.sessionNewIp`. translateLenient keeps an alert
 * flowing (bare key) if one is ever missing, and logs the problem.
 */
@Injectable()
export class AdminSecurityAlertsService {
  private readonly logger = new Logger('AdminSecurityAlerts');

  constructor(
    private readonly outbox: TgOutboxEnqueuer,
    private readonly users: UsersService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'OWNER_ALERT_CHAT_ID'>,
  ) {}

  /** One login code got all OTP_MAX_ATTEMPTS wrong; once per login request. */
  async codeExhausted(
    loginRequestId: string,
    telegramId: bigint,
    admin: AlertAdmin | null,
    attempts: number,
    client: AlertClient,
    now: Date,
  ): Promise<void> {
    await this.toOwners('adminCodeExhausted', loginRequestId, {
      ...this.who(admin, telegramId),
      ...this.where(client, OWNER_LOCALE),
      attempts,
      time: formatTime(now, OWNER_LOCALE),
    });
  }

  /** Too many wrong codes for one admin: login closed for `minutes`; once per lock window. */
  async loginLocked(
    telegramId: bigint,
    admin: AlertAdmin | null,
    failures: number,
    minutes: number,
    windowRef: string,
    now: Date,
  ): Promise<void> {
    await this.toOwners(
      'adminLoginLocked',
      `${alertRefDigest(telegramId.toString())}_${windowRef}`,
      {
        ...this.who(admin, telegramId),
        count: failures,
        minutes,
        time: formatTime(now, OWNER_LOCALE),
      },
    );
  }

  /** The bot's code quota (BOT_CODE_ISSUE_LIMIT) of a real admin ran out; once per window. */
  async codeQuotaExhausted(admin: AlertAdmin, windowRef: string, now: Date): Promise<void> {
    await this.toOwners(
      'adminCodeQuota',
      `${alertRefDigest(admin.telegramId.toString())}_${windowRef}`,
      { ...this.who(admin, admin.telegramId), time: formatTime(now, OWNER_LOCALE) },
    );
  }

  /** The open-link cap was hit (a start flood): once per window bucket. */
  async loginFlood(windowRef: string, open: number, max: number, now: Date): Promise<void> {
    await this.toOwners('adminLoginFlood', windowRef, {
      count: open,
      max,
      time: formatTime(now, OWNER_LOCALE),
    });
  }

  /**
   * A live session used from another network (IPv4 /24, IPv6 /48) than its login. The session
   * stays (mobile networks move); the owners and the admin hear about it, once per session and
   * new prefix. The admin's message has the button that ends that session.
   */
  async sessionNewIp(
    sessionId: string,
    admin: AlertAdmin,
    loginIpMasked: string,
    client: AlertClient,
    now: Date,
  ): Promise<void> {
    const ref = `${sessionId}_${alertRefDigest(maskIp(client.ip) ?? NO_VALUE)}`;
    await this.toOwners('adminSessionNewIp', ref, {
      ...this.who(admin, admin.telegramId),
      ...this.where(client, OWNER_LOCALE),
      ipBefore: loginIpMasked,
      time: formatTime(now, OWNER_LOCALE),
    });
    await this.safely('admin new-ip notice', () =>
      this.toAdmin(sessionId, admin, ref, client, now),
    );
  }

  /** A session used with another User-Agent than its login: it was ended; once per session. */
  async sessionUaChanged(
    sessionId: string,
    admin: AlertAdmin,
    loginUserAgent: string | null,
    client: AlertClient,
    now: Date,
  ): Promise<void> {
    await this.toOwners('adminSessionUaChanged', sessionId, {
      ...this.who(admin, admin.telegramId),
      ...this.where(client, OWNER_LOCALE),
      deviceBefore: deviceLabel(loginUserAgent) ?? this.unknownDevice(OWNER_LOCALE),
      time: formatTime(now, OWNER_LOCALE),
    });
  }

  private async toAdmin(
    sessionId: string,
    admin: AlertAdmin,
    ref: string,
    client: AlertClient,
    now: Date,
  ): Promise<void> {
    const user = await this.users.findByTelegramId(admin.telegramId);
    if (user !== null && user.botBlockedAt !== null) return; // blocked the bot: nobody reads it
    const locale: Locale = user?.locale ?? 'uz';
    const job: TgOutboxJob = {
      chatId: admin.telegramId.toString(),
      text: this.t(locale, 'bot.admin.sessionNewIp', {
        brand: BRAND.name,
        ...this.where(client, locale),
        time: formatTime(now, locale),
      }),
      replyMarkup: {
        inline_keyboard: [
          [
            {
              text: this.t(locale, 'bot.login.deny'),
              callback_data: adminSessionEndCallbackData(sessionId),
            },
          ],
        ],
      },
    };
    await this.outbox.enqueue(tgOutboxJobId('adminnewip', ref), job);
  }

  private async toOwners(kind: string, ref: string, params: TranslateParams): Promise<void> {
    const text = this.t(OWNER_LOCALE, `alerts.${kind}`, params);
    // Each partner separately: one recipient's queue failure must not silence the others.
    for (const chatId of ownerAlertChatIds(this.config.OWNER_ALERT_CHAT_ID)) {
      await this.safely(`owner alert ${kind}`, () =>
        this.outbox.enqueue(tgOutboxJobId('alert', kind, ref, chatId), { chatId, text }),
      );
    }
  }

  private who(admin: AlertAdmin | null, telegramId: bigint): TranslateParams {
    return {
      name: admin?.name ?? NO_VALUE,
      role: admin === null ? NO_VALUE : adminRoleText(OWNER_LOCALE, admin.role),
      telegramId: maskTelegramId(telegramId),
    };
  }

  private where(client: AlertClient, locale: Locale): TranslateParams {
    return {
      device: deviceLabel(client.userAgent) ?? this.unknownDevice(locale),
      ip: maskIp(client.ip) ?? NO_VALUE,
    };
  }

  private unknownDevice(locale: Locale): string {
    return this.t(locale, 'bot.session.unknownDevice');
  }

  private t(locale: Locale, key: string, params: TranslateParams = {}): string {
    return translateLenient(locale, key, params, (problem) => {
      this.logger.warn(`translation problem: ${problem.message}`);
    });
  }

  private async safely(what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      // Name only: an error message from Redis may quote the connection string or the payload.
      this.logger.warn(`${what} not queued: ${error instanceof Error ? error.name : 'unknown'}`);
    }
  }
}
