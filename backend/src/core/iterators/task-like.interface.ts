import { Stage, TaskType } from '@hlopushka/shared';

/** Поля задачи, которые нужны ядру, независимо от способа хранения. */
export interface ITaskLike {
  readonly id: string;
  readonly type: TaskType;
  readonly stage: Stage;
  readonly deadline: Date | null;
}

/** Проверяет, истёк ли срок незавершённой задачи на указанный момент. */
export function isTaskOverdue(task: Pick<ITaskLike, 'stage' | 'deadline'>, now: Date): boolean {
  return task.stage !== Stage.DELIVERY && task.deadline !== null && task.deadline < now;
}
