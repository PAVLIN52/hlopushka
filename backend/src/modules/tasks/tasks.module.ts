import { Module } from '@nestjs/common';

import { TaskCreatorRegistry } from '@/core/patterns/factory';

import { ProjectsModule } from '@/modules/projects/projects.module';

import { TasksController } from './tasks.controller';
import { TasksRepository } from './tasks.repository';
import { TasksService } from './tasks.service';

/** Задачи проекта и доступ к карточкам для доски. */
@Module({
  imports: [ProjectsModule],
  controllers: [TasksController],
  providers: [TaskCreatorRegistry, TasksRepository, TasksService],
  exports: [TasksRepository, TasksService],
})
export class TasksModule {}
