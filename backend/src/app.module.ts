import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { ConfigModule } from '@/config/config.module';
import { AiInfraModule } from '@/infrastructure/ai/ai-infra.module';
import { MailModule } from '@/infrastructure/mail/mail.module';
import { PrismaModule } from '@/infrastructure/prisma/prisma.module';
import { RealtimeModule } from '@/infrastructure/realtime/realtime.module';
import { StorageInfraModule } from '@/infrastructure/storage/storage-infra.module';
import { TelegramInfraModule } from '@/infrastructure/telegram/telegram-infra.module';

import { AiModule } from '@/modules/ai/ai.module';
import { AttachmentsModule } from '@/modules/attachments/attachments.module';
import { AuthModule } from '@/modules/auth/auth.module';
import { BoardsModule } from '@/modules/boards/boards.module';
import { CalendarModule } from '@/modules/calendar/calendar.module';
import { EventsModule } from '@/modules/events/events.module';
import { HealthModule } from '@/modules/health/health.module';
import { InboxModule } from '@/modules/inbox/inbox.module';
import { ProjectsModule } from '@/modules/projects/projects.module';
import { StorageModule } from '@/modules/storage/storage.module';
import { StudiosModule } from '@/modules/studios/studios.module';
import { TasksModule } from '@/modules/tasks/tasks.module';
import { TelegramModule } from '@/modules/telegram/telegram.module';
import { UsersModule } from '@/modules/users/users.module';

/** Корневой модуль. Модули предметной области подключаются по мере реализации историй. */
@Module({
  imports: [
    ThrottlerModule.forRoot({
      skipIf: (context) => context.getType() !== 'http',
      throttlers: [
        {
          ttl: 60_000,
          limit: () => (process.env.NODE_ENV === 'test' ? 1000 : 120),
        },
      ],
    }),
    ConfigModule,
    PrismaModule,
    HealthModule,
    MailModule,
    StorageInfraModule,
    AiInfraModule,
    TelegramInfraModule,
    UsersModule,
    AuthModule,
    StudiosModule,
    ProjectsModule,
    TasksModule,
    BoardsModule,
    EventsModule,
    CalendarModule,
    StorageModule,
    AiModule,
    InboxModule,
    AttachmentsModule,
    TelegramModule,
    RealtimeModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
