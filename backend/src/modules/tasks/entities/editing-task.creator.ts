import { Stage } from '@hlopushka/shared';

import { TaskCreator } from '@/core/patterns/factory';

import { EditingTask } from './editing-task.entity';
import { ITaskData, Task } from './task.entity';

/** Создатель задач для монтажа. */
export class EditingTaskCreator extends TaskCreator<Task, ITaskData> {
  protected createTask(data: ITaskData): Task {
    return new EditingTask(data);
  }

  protected defaultStage(): Stage {
    return Stage.EDITING;
  }
}
