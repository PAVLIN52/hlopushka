import { PriorityQueue } from '@/core/collections';

import { assertCanAdvance } from './iterator.errors';
import { IIterator } from './iterator.interface';
import { isTaskOverdue, ITaskLike } from './task-like.interface';

interface IDeadlineEntry {
  task: ITaskLike;
  deadlineMs: number;
}

/**
 * Паттерн Iterator. Итератор просроченных задач.
 * Начинает с самой ранней даты, используя очередь с приоритетом.
 */
export class DeadlineIterator implements IIterator<ITaskLike> {
  private readonly entries: IDeadlineEntry[];
  private queue: PriorityQueue<IDeadlineEntry>;

  constructor(tasks: readonly ITaskLike[], now = new Date()) {
    this.entries = tasks.flatMap((task) => {
      const deadline = task.deadline;
      return deadline && isTaskOverdue(task, now) ? [{ task, deadlineMs: deadline.getTime() }] : [];
    });
    this.queue = this.createQueue();
  }

  /** Есть ли ещё просроченные задачи. */
  public hasNext(): boolean {
    return !this.queue.isEmpty();
  }

  /** Возвращает следующую просроченную задачу. */
  public next(): ITaskLike {
    assertCanAdvance(this.entries.length, this.hasNext(), 'DeadlineIterator');
    return this.queue.dequeue().task;
  }

  /** Восстанавливает исходное состояние очереди. */
  public reset(): void {
    this.queue = this.createQueue();
  }

  /** Обходит очередь с текущей позиции. */
  public *[Symbol.iterator](): IterableIterator<ITaskLike> {
    while (this.hasNext()) yield this.next();
  }

  private createQueue(): PriorityQueue<IDeadlineEntry> {
    return new PriorityQueue(
      (a, b) => a.deadlineMs - b.deadlineMs || a.task.id.localeCompare(b.task.id),
      this.entries,
    );
  }
}
