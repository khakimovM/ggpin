import { Module } from '@nestjs/common';
import { AdminModule } from '../admin/admin.module';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { BotHandlersService } from './bot-handlers.service';
import { BotLifecycleService } from './bot-lifecycle.service';
import { BotSetupService } from './bot-setup.service';
import { botProvider } from './bot.provider';
import { FirstChoiceStore } from './first-choice-store';
import { LoginContactStore } from './login-contact-store';
import { TelegramWebhookController } from './telegram-webhook.controller';

@Module({
  imports: [UsersModule, AuthModule, AdminModule, NotificationsModule],
  controllers: [TelegramWebhookController],
  providers: [
    botProvider,
    LoginContactStore,
    FirstChoiceStore,
    BotSetupService,
    BotHandlersService,
    BotLifecycleService,
  ],
  exports: [botProvider],
})
export class TelegramModule {}
