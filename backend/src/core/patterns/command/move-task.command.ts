import type { Stage, TaskDto } from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';

import type { CommandVersionTransition, ICommand } from './command.interface';

/** Позиция задачи на доске: этап и лексикографический ранг. */
export interface TaskPlacement {
  stage: Stage;
  rank: string;
}

/** Параметры первичного перемещения задачи. */
export interface MoveTaskParams {
  projectId: string;
  taskId: string;
  actorId: string;
  expectedVersion: number;
  toStage: Stage;
  beforeId?: string;
  afterId?: string;
}

/** Параметры восстановления сохранённой позиции задачи при undo/redo. */
export interface RestoreTaskPlacementParams {
  projectId: string;
  taskId: string;
  actorId: string;
  expectedVersion: number;
  toStage: Stage;
  rank: string;
}

/** Снимок результата перемещения задачи для последующей отмены. */
export interface MovedTaskSnapshot {
  task: TaskDto;
  before: TaskPlacement;
  versionBefore: number;
}

/** Контракт сервиса перемещения задачи для паттерна Command. */
export interface ITaskMover {
  moveTask(params: MoveTaskParams): Promise<MovedTaskSnapshot>;
  restoreTaskPlacement(params: RestoreTaskPlacementParams): Promise<TaskDto>;
}

/**
 * Паттерн Command. Обратимая команда перемещения задачи между этапами или внутри колонки.
 *
 * Запоминает позицию и версии до и после переноса, позволяя откатывать и повторять действие
 * с проверкой оптимистической блокировки.
 */
export class MoveTaskCommand implements ICommand<TaskDto> {
  private before: TaskPlacement | null = null;
  private after: TaskPlacement | null = null;
  private versionBefore: number | null = null;
  private versionAfter: number | null = null;
  private transition: CommandVersionTransition | null = null;

  constructor(
    private readonly mover: ITaskMover,
    private readonly params: MoveTaskParams,
  ) {}

  /** Выполняет перемещение (или повторно применяет его при redo). */
  public async execute(): Promise<TaskDto> {
    if (!this.after || this.versionBefore === null) {
      const snapshot = await this.mover.moveTask(this.params);
      this.before = { stage: snapshot.before.stage, rank: snapshot.before.rank };
      this.after = { stage: snapshot.task.stage, rank: snapshot.task.rank };
      this.versionBefore = snapshot.versionBefore;
      this.versionAfter = snapshot.task.version;
      this.transition = null;
      return snapshot.task;
    }

    const task = await this.mover.restoreTaskPlacement({
      projectId: this.params.projectId,
      taskId: this.params.taskId,
      actorId: this.params.actorId,
      expectedVersion: this.versionBefore,
      toStage: this.after.stage,
      rank: this.after.rank,
    });

    this.after = { stage: task.stage, rank: task.rank };
    const oldVersionAfter = this.versionAfter;
    this.versionAfter = task.version;
    this.transition =
      oldVersionAfter !== null
        ? {
            targetId: this.params.taskId.toLowerCase(),
            fromVersion: oldVersionAfter,
            toVersion: task.version,
          }
        : null;

    return task;
  }

  /** Возвращает задачу в исходный этап и ранг. */
  public async undo(): Promise<TaskDto> {
    if (!this.before || this.versionAfter === null) {
      throw new ValidationException('Команда ещё не выполнялась', null, ErrorCodes.NOTHING_TO_UNDO);
    }

    const task = await this.mover.restoreTaskPlacement({
      projectId: this.params.projectId,
      taskId: this.params.taskId,
      actorId: this.params.actorId,
      expectedVersion: this.versionAfter,
      toStage: this.before.stage,
      rank: this.before.rank,
    });

    this.before = { stage: task.stage, rank: task.rank };
    const oldVersionBefore = this.versionBefore;
    this.versionBefore = task.version;
    this.transition =
      oldVersionBefore !== null
        ? {
            targetId: this.params.taskId.toLowerCase(),
            fromVersion: oldVersionBefore,
            toVersion: task.version,
          }
        : null;

    return task;
  }

  /** Возвращает последний переход версии сущности, вызванный undo или redo. */
  public lastTransition(): CommandVersionTransition | null {
    return this.transition;
  }

  /** Синхронизирует ожидаемые версии, если соседняя команда в истории изменила ту же задачу. */
  public onSiblingVersionChanged(targetId: string, fromVersion: number, toVersion: number): void {
    if (this.params.taskId.toLowerCase() !== targetId.toLowerCase()) {
      return;
    }
    if (this.versionAfter === fromVersion) {
      this.versionAfter = toVersion;
    }
    if (this.versionBefore === fromVersion) {
      this.versionBefore = toVersion;
    }
  }
}
