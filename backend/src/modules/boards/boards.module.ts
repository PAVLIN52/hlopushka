import { Module } from '@nestjs/common';

import { ProjectsModule } from '@/modules/projects/projects.module';
import { TasksModule } from '@/modules/tasks/tasks.module';

import { BoardsController } from './boards.controller';
import { BoardsService } from './boards.service';

/** Чтение доски проекта. */
@Module({
  imports: [ProjectsModule, TasksModule],
  controllers: [BoardsController],
  providers: [BoardsService],
})
export class BoardsModule {}
