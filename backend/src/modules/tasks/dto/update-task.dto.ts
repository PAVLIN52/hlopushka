import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import { Priority, TaskType, UpdateTaskDto as UpdateTaskContract } from '@hlopushka/shared';

import { TASK_DEADLINE, trimTaskTitle } from './create-task.dto';

/** Тело редактирования задачи с ожидаемой версией. */
export class UpdateTaskDto implements UpdateTaskContract {
  @IsInt({ message: 'Ожидаемая версия должна быть целым числом' })
  @Min(0, { message: 'Ожидаемая версия должна быть неотрицательной' })
  @Max(2_147_483_647, { message: 'Ожидаемая версия превышает допустимое значение' })
  public expectedVersion: number;

  @ValidateIf((dto: UpdateTaskDto) => dto.title !== undefined)
  @Transform(trimTaskTitle)
  @IsString({ message: 'Название должно быть строкой' })
  @Length(1, 200, { message: 'Название должно содержать от 1 до 200 символов' })
  @Matches(/^[^\r\n]*$/, { message: 'Название не должно содержать переносы строк' })
  public title?: string;

  @ValidateIf((dto: UpdateTaskDto) => dto.type !== undefined)
  @IsEnum(TaskType, { message: 'Некорректный тип задачи' })
  public type?: TaskType;

  @ValidateIf((dto: UpdateTaskDto) => dto.priority !== undefined)
  @IsEnum(Priority, { message: 'Некорректный приоритет' })
  public priority?: Priority;

  @IsOptional()
  @IsString({ message: 'Описание должно быть строкой' })
  @MaxLength(10_000, { message: 'Описание должно содержать не более 10000 символов' })
  public description?: string | null;

  @IsOptional()
  @IsUUID('all', { message: 'Некорректный идентификатор исполнителя' })
  public assigneeId?: string | null;

  @IsOptional()
  @Matches(TASK_DEADLINE, {
    message: 'Укажите дату, время и часовой пояс срока в формате ISO 8601',
  })
  @IsDateString({ strict: true, strictSeparator: true }, { message: 'Некорректный срок' })
  public deadline?: string | null;
}
