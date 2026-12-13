import type { Locale } from '@repo/shared';
import type { Clock } from '../../common/clock/clock';
import type { AdminLoginService } from '../admin/auth/admin-login.service';
import type { AdminSessionService } from '../admin/auth/admin-session.service';
import type { OtpLoginService } from '../auth/otp-login.service';
import type { WebSessionService } from '../auth/web-session.service';
import type { UsersService } from '../users/users.service';
import type { BotBetaConfig } from './beta-note';
import type { KeyboardConfig } from './keyboards';

export interface BotConfig extends KeyboardConfig, BotBetaConfig {
  readonly TELEGRAM_BOT_USERNAME: string;
  /** The admin panel's origin: its host is the only place an admin code may be typed. */
  readonly ADMIN_URL: string;
  readonly NODE_ENV: 'development' | 'test' | 'production';
}

export interface BotLogger {
  warn(message: string): void;
  error(message: string): void;
}

/** Sets the per-chat menu button (localized text); never throws. */
export interface ChatMenu {
  setForChat(chatId: number, locale: Locale): Promise<void>;
}

/** Which login link an account was asked to share its phone for (one per account). */
export interface PendingLoginStore {
  remember(telegramId: bigint, nonce: string): Promise<void>;
  /** Atomically reads and deletes: at most one caller gets the nonce. */
  take(telegramId: bigint): Promise<string | null>;
}

/** Lets the first-language-choice button count once per account (a replay is a normal change). */
export interface FirstChoiceGate {
  /** Atomically true for the first caller of an account, false for every later one. */
  claim(telegramId: bigint): Promise<boolean>;
}

// Everything the handlers may use. Handlers get domain services only: no Prisma, no money.
export interface BotDeps {
  readonly users: Pick<
    UsersService,
    | 'ensureTelegramUser'
    | 'updateLocale'
    | 'markBotBlocked'
    | 'clearBotBlocked'
    | 'setPhone'
    | 'optOutOfMarketing'
  >;
  readonly login: Pick<OtpLoginService, 'issueCode' | 'deny' | 'status' | 'releaseCode'>;
  readonly sessions: Pick<WebSessionService, 'endSessionFromBot'>;
  readonly adminLogin: Pick<AdminLoginService, 'issueCode' | 'deny' | 'releaseCode'>;
  readonly adminSessions: Pick<AdminSessionService, 'endFromBot'>;
  readonly loginContact: PendingLoginStore;
  readonly firstChoice: FirstChoiceGate;
  readonly clock: Clock;
  readonly config: BotConfig;
  readonly menu: ChatMenu;
  readonly log: BotLogger;
}
