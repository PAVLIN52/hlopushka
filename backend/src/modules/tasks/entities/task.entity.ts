import { Priority, Stage, TaskDto, TaskType } from '@hlopushka/shared';

import { isTaskOverdue, ITaskLike } from '@/core/iterators';

/** Данные доменной задачи, включая загруженного исполнителя. */
export interface ITaskData extends ITaskLike {
  readonly projectId: string;
  readonly title: string;
  readonly description: string | null;
  readonly rank: string;
  readonly priority: Priority;
  readonly assigneeId: string | null;
  readonly assignee: TaskDto['assignee'];
  readonly authorId: string;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Карточка канбан-доски. */
export abstract class Task implements ITaskLike {
  constructor(public readonly data: ITaskData) {}

  public get id(): string {
    return this.data.id;
  }

  public get type(): TaskType {
    return this.data.type;
  }

  public get stage(): Stage {
    return this.data.stage;
  }

  public get deadline(): Date | null {
    return this.data.deadline;
  }

  /** Проверяет срок задачи на указанный момент. */
  public isOverdue(now: Date): boolean {
    return isTaskOverdue(this, now);
  }

  /** Возвращает представление задачи для API. */
  public toDto(now: Date): TaskDto {
    const {
      id,
      title,
      description,
      type,
      stage,
      priority,
      rank,
      assignee,
      authorId,
      deadline,
      version,
      createdAt,
      updatedAt,
    } = this.data;
    return {
      id,
      title,
      description,
      type,
      stage,
      priority,
      rank,
      assignee,
      authorId,
      deadline: deadline?.toISOString() ?? null,
      isOverdue: this.isOverdue(now),
      version,
      createdAt: createdAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    };
  }
}
