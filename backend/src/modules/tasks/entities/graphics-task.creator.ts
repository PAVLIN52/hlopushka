import { Stage } from '@hlopushka/shared';

import { TaskCreator } from '@/core/patterns/factory';

import { GraphicsTask } from './graphics-task.entity';
import { ITaskData, Task } from './task.entity';

/** Создатель задач для работы с графикой. */
export class GraphicsTaskCreator extends TaskCreator<Task, ITaskData> {
  protected createTask(data: ITaskData): Task {
    return new GraphicsTask(data);
  }

  protected defaultStage(): Stage {
    return Stage.PREPRODUCTION;
  }
}
