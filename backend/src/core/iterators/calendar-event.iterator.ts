import { assertCanAdvance } from './iterator.errors';
import { IIterator } from './iterator.interface';

/**
 * Минимальный контракт элемента с временным интервалом для хронологического обхода.
 */
export interface IChronologicalItem {
  readonly id: string;
  readonly startAt: Date;
  readonly endAt: Date;
}

/**
 * Паттерн Iterator. Обобщённый хронологический итератор календарных событий и смен.
 *
 * Создаёт отсортированную копию входной коллекции по возрастанию `startAt`,
 * при равенстве — по `endAt`, затем по `id` (`localeCompare`).
 */
export class CalendarEventIterator<T extends IChronologicalItem> implements IIterator<T> {
  private readonly items: readonly T[];
  private index = 0;

  /**
   * @param items исходная коллекция элементов расписания (не мутируется)
   */
  constructor(items: Iterable<T>) {
    this.items = [...items].sort(
      (a, b) =>
        a.startAt.getTime() - b.startAt.getTime() ||
        a.endAt.getTime() - b.endAt.getTime() ||
        a.id.localeCompare(b.id),
    );
  }

  /** Проверяет, остались ли непройденные события. */
  public hasNext(): boolean {
    return this.index < this.items.length;
  }

  /** Возвращает следующее событие в хронологическом порядке и сдвигает позицию. */
  public next(): T {
    assertCanAdvance(this.items.length, this.hasNext(), 'CalendarEventIterator');
    const item = this.items[this.index] as T;
    this.index += 1;
    return item;
  }

  /** Сбрасывает итератор в начало отсортированной коллекции. */
  public reset(): void {
    this.index = 0;
  }

  /** Обходит события с текущей позиции для поддержки `for...of`. */
  public *[Symbol.iterator](): IterableIterator<T> {
    while (this.hasNext()) yield this.next();
  }
}
