import { Stage } from '@hlopushka/shared';

import { ITaskLike } from '@/core/iterators';

/** Данные для фабрики. Если этап опущен, создатель назначает его по типу задачи. */
export type TaskCreatorData<TData extends ITaskLike> = Omit<TData, 'stage'> & { stage?: Stage };

/** Factory Method. Выбирает этап и делегирует создание задачи конкретному создателю. */
export abstract class TaskCreator<T extends ITaskLike, TData extends ITaskLike = ITaskLike> {
  /** Создаёт задачу, сохраняя явно указанный этап. */
  public create(data: TaskCreatorData<TData>): T {
    return this.createTask({ ...data, stage: this.resolveStage(data.stage) });
  }

  /** Возвращает указанный или начальный этап задачи. */
  public resolveStage(stage?: Stage): Stage {
    return stage ?? this.defaultStage();
  }

  /** Создаёт задачу нужного подкласса. */
  protected abstract createTask(data: Omit<TData, 'stage'> & { stage: Stage }): T;

  /** Возвращает начальный этап для данного типа задачи. */
  protected abstract defaultStage(): Stage;
}
