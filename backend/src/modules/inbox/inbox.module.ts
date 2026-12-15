import { Module } from '@nestjs/common';

import { ProjectsModule } from '@/modules/projects/projects.module';
import { TasksModule } from '@/modules/tasks/tasks.module';

import { InboxController } from './inbox.controller';
import { InboxRepository } from './inbox.repository';
import { InboxService } from './inbox.service';

/** Модуль «Пачки» материалов проекта и конвертации материалов в задачи доски. */
@Module({
  imports: [ProjectsModule, TasksModule],
  controllers: [InboxController],
  providers: [InboxRepository, InboxService],
  exports: [InboxService, InboxRepository],
})
export class InboxModule {}
