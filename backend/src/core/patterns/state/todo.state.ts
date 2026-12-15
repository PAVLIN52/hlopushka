import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** State. Состояние этапа «Сделать»: переход разрешён только в «В процессе». */
export class TodoState extends StageState {
  public readonly stage = Stage.TODO;

  /** Разрешает перевод задачи только в работу («В процессе»). */
  protected canMoveTo(target: Stage): boolean {
    return target === Stage.IN_PROGRESS;
  }
}
