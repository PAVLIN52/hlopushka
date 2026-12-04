import { Stage } from '@hlopushka/shared';

import { TaskCreator } from '@/core/patterns/factory';

import { OtherTask } from './other-task.entity';
import { ITaskData, Task } from './task.entity';

/** Создатель задач для прочих работ. */
export class OtherTaskCreator extends TaskCreator<Task, ITaskData> {
  protected createTask(data: ITaskData): Task {
    return new OtherTask(data);
  }

  protected defaultStage(): Stage {
    return Stage.PREPRODUCTION;
  }
}
