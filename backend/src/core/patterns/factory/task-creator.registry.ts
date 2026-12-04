import { TaskType } from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';
import { ITaskLike } from '@/core/iterators';

import { TaskCreator } from './task.creator';

/** Хранит создателей задач для паттерна Factory Method. */
export class TaskCreatorRegistry<T extends ITaskLike, TData extends ITaskLike = ITaskLike> {
  private readonly creators = new Map<TaskType, TaskCreator<T, TData>>();

  /** Связывает тип задачи с создателем. */
  public register(type: TaskType, creator: TaskCreator<T, TData>): void {
    this.creators.set(type, creator);
  }

  /** Возвращает создателя для типа задачи или сообщает, что тип неизвестен. */
  public get(type: TaskType): TaskCreator<T, TData> {
    const creator = this.creators.get(type);
    if (!creator)
      throw new ValidationException('Неизвестный тип задачи', type, ErrorCodes.UNKNOWN_TASK_TYPE);
    return creator;
  }
}
