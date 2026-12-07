import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** Паттерн State. Состояние этапа цветокоррекции. */
export class ColorState extends StageState {
  public readonly stage = Stage.COLOR;

  /** Разрешает прямой переход на сдачу. */
  protected override canAdvanceToDelivery(): boolean {
    return true;
  }
}
