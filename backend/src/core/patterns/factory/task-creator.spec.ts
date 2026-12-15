import { Stage, TaskType } from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';
import { ITaskLike } from '@/core/iterators';

import { TaskCreator, TaskCreatorRegistry } from './index';

class FakeTaskCreator extends TaskCreator<ITaskLike> {
  protected createTask(data: ITaskLike): ITaskLike {
    return data;
  }

  protected defaultStage(): Stage {
    return Stage.TODO;
  }
}

describe('TaskCreator и TaskCreatorRegistry', () => {
  const creator = new FakeTaskCreator();
  const data = { id: 'task', type: TaskType.EDITING, deadline: null };

  it('подставляет этап по умолчанию', () => {
    expect(creator.create(data)).toEqual({ ...data, stage: Stage.TODO });
  });

  it('сохраняет явно переданный этап', () => {
    expect(creator.create({ ...data, stage: Stage.IN_PROGRESS }).stage).toBe(Stage.IN_PROGRESS);
  });

  it('возвращает зарегистрированного создателя и отклоняет неизвестный тип', () => {
    const registry = new TaskCreatorRegistry<ITaskLike>();
    registry.register(TaskType.EDITING, creator);

    expect(registry.get(TaskType.EDITING)).toBe(creator);
    expect(() => registry.get(TaskType.COLOR)).toThrow(ValidationException);
    expect(() => registry.get(TaskType.COLOR)).toThrow(
      expect.objectContaining({ code: ErrorCodes.UNKNOWN_TASK_TYPE }),
    );
  });
});
