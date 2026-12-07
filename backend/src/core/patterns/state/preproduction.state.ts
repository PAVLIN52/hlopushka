import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** Состояние этапа препродакшна. */
export class PreproductionState extends StageState {
  public readonly stage = Stage.PREPRODUCTION;
}
