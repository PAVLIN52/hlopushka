import { Stage } from '@hlopushka/shared';

import { TaskCreator } from '@/core/patterns/factory';

import { ShootingTask } from './shooting-task.entity';
import { ITaskData, Task } from './task.entity';

/** Создатель задач для съёмки. */
export class ShootingTaskCreator extends TaskCreator<Task, ITaskData> {
  protected createTask(data: ITaskData): Task {
    return new ShootingTask(data);
  }

  protected defaultStage(): Stage {
    return Stage.PREPRODUCTION;
  }
}
