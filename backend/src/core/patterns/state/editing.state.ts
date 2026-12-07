import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** Паттерн State. Состояние этапа монтажа. */
export class EditingState extends StageState {
  public readonly stage = Stage.EDITING;
}
