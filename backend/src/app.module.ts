import { Module } from '@nestjs/common';

import { ConfigModule } from '@/config/config.module';
import { MailModule } from '@/infrastructure/mail/mail.module';
import { PrismaModule } from '@/infrastructure/prisma/prisma.module';
import { RealtimeModule } from '@/infrastructure/realtime/realtime.module';

import { AuthModule } from '@/modules/auth/auth.module';
import { BoardsModule } from '@/modules/boards/boards.module';
import { CalendarModule } from '@/modules/calendar/calendar.module';
import { EventsModule } from '@/modules/events/events.module';
import { ProjectsModule } from '@/modules/projects/projects.module';
import { StudiosModule } from '@/modules/studios/studios.module';
import { TasksModule } from '@/modules/tasks/tasks.module';
import { UsersModule } from '@/modules/users/users.module';

/** Корневой модуль. Модули предметной области подключаются по мере реализации историй. */
@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    MailModule,
    UsersModule,
    AuthModule,
    StudiosModule,
    ProjectsModule,
    TasksModule,
    BoardsModule,
    EventsModule,
    CalendarModule,
    RealtimeModule,
  ],
})
export class AppModule {}
