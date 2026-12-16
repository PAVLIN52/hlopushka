import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
} from 'class-validator';

import { ConvertInboxItemToTaskDto, Priority, TaskType } from '@hlopushka/shared';

import { trimInboxString } from './create-inbox-item.dto';

/** Тело запроса на конвертацию материала «Пачки» в задачу на канбан-доске. */
export class ConvertInboxItemDto implements ConvertInboxItemToTaskDto {
  @IsOptional()
  @Transform(trimInboxString)
  @IsString({ message: 'Название задачи должно быть строкой' })
  @Length(1, 200, { message: 'Название задачи должно содержать от 1 до 200 символов' })
  public title?: string;

  @IsOptional()
  @IsString({ message: 'Описание задачи должно быть строкой' })
  @MaxLength(10_000, { message: 'Описание задачи должно содержать не более 10000 символов' })
  public description?: string;

  @IsOptional()
  @IsEnum(TaskType, { message: 'Некорректный тип задачи' })
  public type?: TaskType;

  @IsOptional()
  @IsEnum(Priority, { message: 'Некорректный приоритет задачи' })
  public priority?: Priority;

  @IsOptional()
  @IsUUID('4', { message: 'Идентификатор исполнителя должен быть валидным UUID v4' })
  public assigneeId?: string;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'Срок задачи должен быть в формате ISO 8601' })
  public deadline?: string;
}
