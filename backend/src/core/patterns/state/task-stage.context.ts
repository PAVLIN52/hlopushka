import { Stage } from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';

import { ColorState } from './color.state';
import { DeliveryState } from './delivery.state';
import { EditingState } from './editing.state';
import { PreproductionState } from './preproduction.state';
import { ShootingState } from './shooting.state';
import { SoundState } from './sound.state';
import { StageState } from './stage.state';

const states: Readonly<Record<Stage, StageState>> = {
  PREPRODUCTION: new PreproductionState(),
  SHOOTING: new ShootingState(),
  EDITING: new EditingState(),
  COLOR: new ColorState(),
  SOUND: new SoundState(),
  DELIVERY: new DeliveryState(),
};

/** State. Хранит текущий этап задачи и делегирует ему проверку перехода. */
export class TaskStageContext {
  private state: StageState;

  constructor(stage: Stage) {
    this.state = states[stage];
  }

  /** Возвращает текущий этап. */
  public current(): Stage {
    return this.state.stage;
  }

  /** Переводит задачу на другой этап или сообщает о нарушении правил перехода. */
  public transitionTo(to: Stage): void {
    if (!this.state.canTransitionTo(to)) {
      throw new ValidationException(
        'Переход между этапами недоступен',
        { from: this.state.stage, to, allowed: this.state.allowedTransitions() },
        ErrorCodes.STAGE_TRANSITION_FORBIDDEN,
      );
    }
    this.state = states[to];
  }
}
