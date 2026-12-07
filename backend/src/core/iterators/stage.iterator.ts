import { Stage, STAGE_ORDER } from '@hlopushka/shared';

import { assertCanAdvance } from './iterator.errors';
import { IIterator } from './iterator.interface';

/** Направление обхода этапов производства. */
export type StageDirection = 'forward' | 'backward';

/** Паттерн Iterator. Итератор этапов производства, включая указанный начальный этап. */
export class StageIterator implements IIterator<Stage> {
  private readonly startIndex: number;
  private readonly step: number;
  private cursor: number;

  constructor(start: Stage, direction: StageDirection = 'forward') {
    this.startIndex = STAGE_ORDER.indexOf(start);
    this.step = direction === 'forward' ? 1 : -1;
    this.cursor = this.startIndex;
  }

  /** Проверяет, остались ли этапы в выбранном направлении. */
  public hasNext(): boolean {
    return this.cursor >= 0 && this.cursor < STAGE_ORDER.length;
  }

  /** Возвращает текущий этап и сдвигает позицию. */
  public next(): Stage {
    const size = this.startIndex === -1 ? 0 : STAGE_ORDER.length;
    assertCanAdvance(size, this.hasNext(), 'StageIterator');

    const stage = STAGE_ORDER[this.cursor] as Stage;
    this.cursor += this.step;
    return stage;
  }

  /** Возвращает итератор к начальному этапу. */
  public reset(): void {
    this.cursor = this.startIndex;
  }

  /** Обходит этапы с текущей позиции. */
  public *[Symbol.iterator](): IterableIterator<Stage> {
    while (this.hasNext()) yield this.next();
  }
}
