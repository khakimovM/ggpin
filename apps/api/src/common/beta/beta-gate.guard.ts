import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/config.module';
import { isBetaAllowed } from '../../config/beta-env';
import type { AuthRequest } from '../auth/auth-user';
import { AppError } from '../exceptions/app-error';

/**
 * The closed beta gate (D-73 (12)) on the routes where money comes in: `POST /orders`,
 * `POST /payments/intents` and `POST /payments/intents/:id/pay-link` (cancel stays open). A route guard, so Nest runs it after the global UserAuthGuard (the
 * caller is known) and before every pipe: a refused caller gets `403 BETA_CLOSED` before body
 * validation, idempotency or any rate counter, and nothing is written. List it FIRST in
 * @UseGuards so a later guard with side effects (TopupCreateGuard counts requests) never runs.
 * Admin routes never carry it; catalog and login stay open.
 */
@Injectable()
export class BetaGateGuard implements CanActivate {
  constructor(
    @Inject(APP_CONFIG)
    private readonly config: Pick<AppConfig, 'BETA_MODE' | 'BETA_ALLOWLIST_TELEGRAM_IDS'>,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const user = context.switchToHttp().getRequest<AuthRequest>().authUser;
    if (user === undefined) throw new AppError('UNAUTHORIZED');
    if (!isBetaAllowed(this.config, user.telegramId)) throw new AppError('BETA_CLOSED');
    return true;
  }
}
