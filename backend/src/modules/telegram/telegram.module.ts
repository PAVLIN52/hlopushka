import { Module } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { BoardEventBusModule } from '@/infrastructure/realtime/board-event-bus.module';

import { AiModule } from '@/modules/ai/ai.module';
import { AttachmentsModule } from '@/modules/attachments/attachments.module';
import { InboxModule } from '@/modules/inbox/inbox.module';
import { StorageModule } from '@/modules/storage/storage.module';
import { StudiosModule } from '@/modules/studios/studios.module';

import { TelegramWebhookController } from './telegram-webhook.controller';
import { TelegramController } from './telegram.controller';
import { TelegramRepository } from './telegram.repository';
import { TelegramService } from './telegram.service';

/**
 * Модуль интеграции Telegram-бота (`/add`, привязка аккаунтов и чатов, буфер сообщений,
 * ИИ-разбор материалов, inline-подтверждение и перекладка файлов в облачное хранилище).
 */
@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: 60_000,
        limit: 120,
      },
    ]),
    StudiosModule,
    StorageModule,
    AiModule,
    InboxModule,
    AttachmentsModule,
    BoardEventBusModule,
  ],
  controllers: [TelegramController, TelegramWebhookController],
  providers: [TelegramRepository, TelegramService, ThrottlerGuard],
  exports: [TelegramService, TelegramRepository],
})
export class TelegramModule {}
