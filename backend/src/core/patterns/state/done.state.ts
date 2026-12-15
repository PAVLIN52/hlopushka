import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** State. Состояние этапа «Готово»: переход разрешён в «В процессе» и «На правки». */
export class DoneState extends StageState {
  public readonly stage = Stage.DONE;

  /** Разрешает возврат в «В процессе» или отправку «На правки», запрещая прямой откат в «Сделать». */
  protected canMoveTo(target: Stage): boolean {
    return target === Stage.IN_PROGRESS || target === Stage.REVISIONS;
  }
}
