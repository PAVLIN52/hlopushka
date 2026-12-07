import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** Паттерн State. Состояние этапа работы со звуком. */
export class SoundState extends StageState {
  public readonly stage = Stage.SOUND;

  /** Разрешает прямой переход на сдачу. */
  protected override canAdvanceToDelivery(): boolean {
    return true;
  }
}
