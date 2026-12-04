import { Stage } from '@hlopushka/shared';

import { TaskCreator } from '@/core/patterns/factory';

import { ColorTask } from './color-task.entity';
import { ITaskData, Task } from './task.entity';

/** Создатель задач для цветокоррекции. */
export class ColorTaskCreator extends TaskCreator<Task, ITaskData> {
  protected createTask(data: ITaskData): Task {
    return new ColorTask(data);
  }

  protected defaultStage(): Stage {
    return Stage.COLOR;
  }
}
