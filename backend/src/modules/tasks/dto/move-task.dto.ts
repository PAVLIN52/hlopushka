import { IsEnum, IsInt, IsUUID, Max, Min, ValidateIf } from 'class-validator';

import { Stage } from '@hlopushka/shared';

export interface IMoveTaskInput {
  expectedVersion: number;
  toStage: Stage;
  beforeId?: string;
  afterId?: string;
}

/** Тело запроса на перенос или перестановку карточки. */
export class MoveTaskDto implements IMoveTaskInput {
  @IsInt({ message: 'Ожидаемая версия должна быть целым числом' })
  @Min(0, { message: 'Ожидаемая версия должна быть неотрицательной' })
  @Max(2_147_483_647, { message: 'Ожидаемая версия превышает допустимое значение' })
  public expectedVersion: number;

  @IsEnum(Stage, { message: 'Некорректный этап' })
  public toStage: Stage;

  @ValidateIf((dto: MoveTaskDto) => dto.beforeId !== undefined)
  @IsUUID('all', { message: 'Некорректный идентификатор следующей задачи' })
  public beforeId?: string;

  @ValidateIf((dto: MoveTaskDto) => dto.afterId !== undefined)
  @IsUUID('all', { message: 'Некорректный идентификатор предыдущей задачи' })
  public afterId?: string;
}
