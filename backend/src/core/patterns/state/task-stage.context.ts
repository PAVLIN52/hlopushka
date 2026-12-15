import { Stage } from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';

import { DoneState } from './done.state';
import { InProgressState } from './in-progress.state';
import { RevisionsState } from './revisions.state';
import { StageState } from './stage.state';
import { TodoState } from './todo.state';

const states: Readonly<Record<Stage, StageState>> = {
  [Stage.TODO]: new TodoState(),
  [Stage.IN_PROGRESS]: new InProgressState(),
  [Stage.DONE]: new DoneState(),
  [Stage.REVISIONS]: new RevisionsState(),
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
