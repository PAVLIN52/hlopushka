import { LinkedList, ListNode } from '@/core/collections';
import { CustomException, ErrorCodes, ValidationException } from '@/core/exceptions';

import type { ICommand } from './command.interface';

/** Максимальное число команд в истории по умолчанию. */
export const DEFAULT_MAX_HISTORY = 50;

/** Состояние доступности операций отмены и повтора в истории команд. */
export interface CommandHistoryState {
  canUndo: boolean;
  canRedo: boolean;
}

/**
 * Паттерн Command. Журнал обратимых команд на базе двусвязного списка с поддержкой undo/redo.
 *
 * Ограничивает глубину истории значением `maxSize` (по умолчанию 50), удаляя самые старые записи.
 */
export class CommandHistory<T = unknown> {
  private readonly commands = new LinkedList<ICommand<T>>();
  private cursor: ListNode<ICommand<T>> | null = null;

  constructor(private readonly maxSize = DEFAULT_MAX_HISTORY) {
    if (!Number.isInteger(maxSize) || maxSize < 1) {
      throw new ValidationException(
        'Максимальный размер истории должен быть целым числом не меньше 1',
        { maxSize },
        ErrorCodes.VALIDATION,
      );
    }
  }

  /** Текущее количество команд в истории. */
  public get size(): number {
    return this.commands.size;
  }

  /** Доступна ли отмена последней выполненной команды. */
  public canUndo(): boolean {
    return this.cursor !== null;
  }

  /** Доступен ли повтор отменённой команды. */
  public canRedo(): boolean {
    return (this.cursor ? this.cursor.next : this.commands.first) !== null;
  }

  /** Возвращает текущее состояние доступности undo/redo. */
  public state(): CommandHistoryState {
    return {
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
    };
  }

  /** Выполняет команду и добавляет её в историю, отбрасывая хвост повтора. */
  public async execute<R extends T>(command: ICommand<R>): Promise<R> {
    const result = await command.execute();
    this.commands.removeAfter(this.cursor);
    this.cursor = this.commands.append(command);
    while (this.commands.size > this.maxSize) {
      this.commands.removeFirst();
    }
    return result;
  }

  /** Отменяет текущую команду и сдвигает курсор назад. */
  public async undo(): Promise<T> {
    if (!this.cursor) {
      throw new ValidationException('Нет действий для отмены', null, ErrorCodes.NOTHING_TO_UNDO);
    }

    const node = this.cursor;
    try {
      const result = await node.value.undo();
      this.cursor = node.prev;
      this.propagateVersionChange(node.value);
      return result;
    } catch (error) {
      if (error instanceof CustomException) {
        const prev = node.prev;
        this.commands.remove(node);
        this.cursor = prev;
      }
      throw error;
    }
  }

  /** Повторяет следующую отменённую команду и сдвигает курсор вперёд. */
  public async redo(): Promise<T> {
    const node = this.cursor ? this.cursor.next : this.commands.first;
    if (!node) {
      throw new ValidationException('Нет действий для повтора', null, ErrorCodes.NOTHING_TO_REDO);
    }

    try {
      const result = await node.value.execute();
      this.cursor = node;
      this.propagateVersionChange(node.value);
      return result;
    } catch (error) {
      if (error instanceof CustomException) {
        this.commands.remove(node);
      }
      throw error;
    }
  }

  /** Полностью очищает историю команд. */
  public clear(): void {
    this.commands.removeAfter(null);
    this.cursor = null;
  }

  private propagateVersionChange(command: ICommand<T>): void {
    const transition = command.lastTransition?.();
    if (!transition) {
      return;
    }
    for (const sibling of this.commands) {
      if (sibling !== command) {
        sibling.onSiblingVersionChanged?.(
          transition.targetId,
          transition.fromVersion,
          transition.toVersion,
        );
      }
    }
  }
}
