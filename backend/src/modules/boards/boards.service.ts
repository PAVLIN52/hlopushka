import { Injectable, OnModuleDestroy } from '@nestjs/common';

import { BoardDto, BoardHistoryDto, Stage, STAGE_ORDER, TaskDto } from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';
import { DeadlineIterator } from '@/core/iterators';
import { CommandHistory, MoveTaskCommand } from '@/core/patterns/command';

import { IMoveTaskInput } from '@/modules/tasks/dto/move-task.dto';
import { TasksRepository } from '@/modules/tasks/tasks.repository';
import { ITaskMoveResult, TasksService } from '@/modules/tasks/tasks.service';

export type { ITaskMoveResult };

/** Время жизни неактивной личной истории команд пользователя (2 часа). */
export const HISTORY_TTL_MS = 2 * 60 * 60 * 1000;

/** Интервал фоновой очистки устаревших историй команд (10 минут). */
export const HISTORY_CLEANUP_INTERVAL_MS = 10 * 60 * 1000;

/** Максимальное число одновременно хранимых в памяти историй (LRU-лимит). */
export const MAX_PROJECT_HISTORIES = 500;

interface IHistoryEntry {
  history: CommandHistory<TaskDto>;
  lastActivityAt: number;
}

/** Собирает доску проекта и управляет личной историей перемещений карточек. */
@Injectable()
export class BoardsService implements OnModuleDestroy {
  private readonly histories = new Map<string, IHistoryEntry>();
  private readonly historyOperations = new Map<string, Promise<void>>();
  private cleanupTimer: ReturnType<typeof setInterval> | null;

  constructor(
    private readonly tasks: TasksRepository,
    private readonly tasksService: TasksService,
  ) {
    this.cleanupTimer = setInterval(() => this.evictExpired(), HISTORY_CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref();
  }

  /** Возвращает колонки доски, просроченные задачи и состояние истории пользователя. */
  public async getBoard(projectId: string, userId: string): Promise<BoardDto> {
    const tasks = await this.tasks.findByProjectOrdered(projectId);
    const now = new Date();
    const byStage = new Map<Stage, TaskDto[]>(STAGE_ORDER.map((stage) => [stage, []]));
    for (const task of tasks) byStage.get(task.stage)?.push(task.toDto(now));

    return {
      columns: STAGE_ORDER.map((stage) => ({ stage, tasks: byStage.get(stage) ?? [] })),
      overdue: Array.from(new DeadlineIterator(tasks, now), (task) => task.id),
      history: this.historyState(userId, projectId),
    };
  }

  /** Перемещает задачу через `MoveTaskCommand` и сохраняет действие в истории пользователя. */
  public moveTask(
    projectId: string,
    taskId: string,
    actorId: string,
    dto: IMoveTaskInput,
  ): Promise<ITaskMoveResult> {
    const key = this.historyKey(actorId, projectId);
    return this.inHistoryOrder(key, async () => {
      const now = Date.now();
      const existing = this.getActiveEntry(actorId, projectId, now);
      const entry = existing ?? { history: new CommandHistory<TaskDto>(), lastActivityAt: now };
      entry.lastActivityAt = now;

      const command = new MoveTaskCommand(this.tasksService, {
        projectId,
        taskId,
        actorId,
        expectedVersion: dto.expectedVersion,
        toStage: dto.toStage,
        beforeId: dto.beforeId,
        afterId: dto.afterId,
      });
      const task = await entry.history.execute(command);
      entry.lastActivityAt = Date.now();
      this.touchEntry(key, entry);
      this.enforceHistoryCap(entry.lastActivityAt);
      return { task, history: entry.history.state() };
    });
  }

  /** Отменяет последнее перемещение пользователя в рамках проекта. */
  public undo(projectId: string, userId: string): Promise<ITaskMoveResult> {
    const key = this.historyKey(userId, projectId);
    return this.inHistoryOrder(key, async () => {
      const entry = this.getActiveEntry(userId, projectId);
      if (!entry) {
        throw new ValidationException('Нет действий для отмены', null, ErrorCodes.NOTHING_TO_UNDO);
      }
      entry.lastActivityAt = Date.now();
      this.touchEntry(key, entry);
      const task = await entry.history.undo();
      entry.lastActivityAt = Date.now();
      return { task, history: entry.history.state() };
    });
  }

  /** Повторяет последнюю отменённую команду пользователя в рамках проекта. */
  public redo(projectId: string, userId: string): Promise<ITaskMoveResult> {
    const key = this.historyKey(userId, projectId);
    return this.inHistoryOrder(key, async () => {
      const entry = this.getActiveEntry(userId, projectId);
      if (!entry) {
        throw new ValidationException('Нет действий для повтора', null, ErrorCodes.NOTHING_TO_REDO);
      }
      entry.lastActivityAt = Date.now();
      this.touchEntry(key, entry);
      const task = await entry.history.redo();
      entry.lastActivityAt = Date.now();
      return { task, history: entry.history.state() };
    });
  }

  /** Возвращает доступность отмены и повтора для пары пользователь + проект. */
  public historyState(userId: string, projectId: string): BoardHistoryDto {
    const entry = this.getActiveEntry(userId, projectId);
    return entry ? entry.history.state() : { canUndo: false, canRedo: false };
  }

  /** Удаляет все истории, неактивные не менее `HISTORY_TTL_MS`. */
  public evictExpired(now = Date.now()): void {
    for (const [key, entry] of this.histories.entries()) {
      if (now - entry.lastActivityAt >= HISTORY_TTL_MS) {
        this.histories.delete(key);
      }
    }
  }

  /** Останавливает фоновый таймер очистки и освобождает хранимые истории. */
  public dispose(): void {
    if (this.cleanupTimer !== null) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    this.histories.clear();
  }

  public onModuleDestroy(): void {
    this.dispose();
  }

  private historyKey(userId: string, projectId: string): string {
    return `${userId.toLowerCase()}:${projectId.toLowerCase()}`;
  }

  private getActiveEntry(userId: string, projectId: string, now = Date.now()): IHistoryEntry | null {
    const key = this.historyKey(userId, projectId);
    const entry = this.histories.get(key);
    if (!entry) return null;
    if (now - entry.lastActivityAt >= HISTORY_TTL_MS) {
      this.histories.delete(key);
      return null;
    }
    return entry;
  }

  private touchEntry(key: string, entry: IHistoryEntry): void {
    this.histories.delete(key);
    this.histories.set(key, entry);
  }

  private enforceHistoryCap(now: number): void {
    if (this.histories.size <= MAX_PROJECT_HISTORIES) return;
    this.evictExpired(now);
    while (this.histories.size > MAX_PROJECT_HISTORIES) {
      const oldestKey = this.histories.keys().next().value;
      if (oldestKey === undefined) break;
      this.histories.delete(oldestKey);
    }
  }

  // Операции с историей одного пользователя в проекте выполняются строго последовательно.
  private async inHistoryOrder<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const result = (this.historyOperations.get(key) ?? Promise.resolve()).then(operation);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.historyOperations.set(key, tail);

    try {
      return await result;
    } finally {
      if (this.historyOperations.get(key) === tail) {
        this.historyOperations.delete(key);
      }
    }
  }
}
