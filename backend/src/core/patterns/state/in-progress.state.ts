import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** State. Состояние этапа «В процессе»: переход разрешён в любую другую колонку. */
export class InProgressState extends StageState {
  public readonly stage = Stage.IN_PROGRESS;

  /** Разрешает перевод в «Сделать», «Готово» и «На правки». */
  protected canMoveTo(target: Stage): boolean {
    return target === Stage.TODO || target === Stage.DONE || target === Stage.REVISIONS;
  }
}
