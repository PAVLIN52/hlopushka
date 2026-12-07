import { Module } from '@nestjs/common';

import { ConfigModule } from '@/config/config.module';
import { PrismaModule } from '@/infrastructure/prisma/prisma.module';
import { RealtimeModule } from '@/infrastructure/realtime/realtime.module';

import { AuthModule } from '@/modules/auth/auth.module';
import { BoardsModule } from '@/modules/boards/boards.module';
import { ProjectsModule } from '@/modules/projects/projects.module';
import { StudiosModule } from '@/modules/studios/studios.module';
import { TasksModule } from '@/modules/tasks/tasks.module';
import { UsersModule } from '@/modules/users/users.module';

/** Корневой модуль. Модули предметной области подключаются по мере реализации историй. */
@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    UsersModule,
    AuthModule,
    StudiosModule,
    ProjectsModule,
    TasksModule,
    BoardsModule,
    RealtimeModule,
  ],
})
export class AppModule {}
