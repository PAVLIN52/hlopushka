import { Stage } from '@hlopushka/shared';

import { StageState } from './stage.state';

/** Паттерн State. Состояние этапа сдачи. */
export class DeliveryState extends StageState {
  public readonly stage = Stage.DELIVERY;
}
