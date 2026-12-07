import { Stage } from '@hlopushka/shared';

import { TaskCreator } from '@/core/patterns/factory';

import { SoundTask } from './sound-task.entity';
import { ITaskData, Task } from './task.entity';

/** Создатель задач для работы со звуком. */
export class SoundTaskCreator extends TaskCreator<Task, ITaskData> {
  protected createTask(data: ITaskData): Task {
    return new SoundTask(data);
  }

  protected defaultStage(): Stage {
    return Stage.SOUND;
  }
}
