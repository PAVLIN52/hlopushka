import { Module } from '@nestjs/common';

import { ProjectsModule } from '@/modules/projects/projects.module';
import { TasksModule } from '@/modules/tasks/tasks.module';

import { BoardsController, TaskMoveController } from './boards.controller';
import { BoardsService } from './boards.service';

/** Чтение доски проекта, перемещение карточек и личная история отмены/повтора. */
@Module({
  imports: [ProjectsModule, TasksModule],
  controllers: [BoardsController, TaskMoveController],
  providers: [BoardsService],
  exports: [BoardsService],
})
export class BoardsModule {}
