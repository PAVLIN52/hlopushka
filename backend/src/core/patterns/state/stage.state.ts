import { Stage } from '@hlopushka/shared';

import { StageIterator } from '@/core/iterators';

/** State. Определяет доступные переходы с текущего этапа производства. */
export abstract class StageState {
  /** Этап, правила которого представляет состояние. */
  public abstract readonly stage: Stage;

  /** Возвращает остальные этапы, на которые можно перенести карточку. */
  public allowedTransitions(): Stage[] {
    const earlier = [...new StageIterator(this.stage, 'backward')].slice(1).reverse();
    const later = [...new StageIterator(this.stage, 'forward')].slice(1);
    return [
      ...earlier,
      ...later.filter((stage) => stage !== Stage.DELIVERY || this.canAdvanceToDelivery()),
    ];
  }

  /** Учитывает допустимые переходы и перестановку карточки в её текущей колонке. */
  public canTransitionTo(target: Stage): boolean {
    return target === this.stage || this.allowedTransitions().includes(target);
  }

  /** Определяет, можно ли перевести карточку на сдачу. */
  protected canAdvanceToDelivery(): boolean {
    return false;
  }
}
