import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** State. Состояние этапа «На правки»: переход разрешён в любую другую колонку. */
export class RevisionsState extends StageState {
  public readonly stage = Stage.REVISIONS;

  /** Разрешает перевод в «Сделать», «В процессе» и «Готово». */
  protected canMoveTo(target: Stage): boolean {
    return target === Stage.TODO || target === Stage.IN_PROGRESS || target === Stage.DONE;
  }
}
