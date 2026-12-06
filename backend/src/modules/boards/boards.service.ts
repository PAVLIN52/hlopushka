import { Injectable } from '@nestjs/common';

import { BoardDto, Stage, STAGE_ORDER, TaskDto } from '@hlopushka/shared';

import { DeadlineIterator } from '@/core/iterators';

import { TasksRepository } from '@/modules/tasks/tasks.repository';

/** Собирает доску проекта и список просроченных карточек. */
@Injectable()
export class BoardsService {
  constructor(private readonly tasks: TasksRepository) {}

  public async getBoard(projectId: string): Promise<BoardDto> {
    const tasks = await this.tasks.findByProjectOrdered(projectId);
    const now = new Date();
    const byStage = new Map<Stage, TaskDto[]>(STAGE_ORDER.map((stage) => [stage, []]));
    for (const task of tasks) byStage.get(task.stage)?.push(task.toDto(now));

    return {
      columns: STAGE_ORDER.map((stage) => ({ stage, tasks: byStage.get(stage) ?? [] })),
      overdue: Array.from(new DeadlineIterator(tasks, now), (task) => task.id),
      history: { canUndo: false, canRedo: false },
    };
  }
}
