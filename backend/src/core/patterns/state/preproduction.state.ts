import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** Паттерн State. Состояние этапа препродакшна. */
export class PreproductionState extends StageState {
  public readonly stage = Stage.PREPRODUCTION;
}
