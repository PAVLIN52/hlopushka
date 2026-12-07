import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** Состояние этапа сдачи. */
export class DeliveryState extends StageState {
  public readonly stage = Stage.DELIVERY;
}
