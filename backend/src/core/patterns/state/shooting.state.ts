import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** Состояние этапа съёмки. */
export class ShootingState extends StageState {
  public readonly stage = Stage.SHOOTING;
}
