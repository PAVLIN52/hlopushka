import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

import { CreateTaskDto as CreateTaskContract, Priority, Stage, TaskType } from '@hlopushka/shared';

/** Время срока с обязательным обозначением часового пояса. */
export const TASK_DEADLINE =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/;

export const trimTaskTitle = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** Тело создания задачи. */
export class CreateTaskDto implements CreateTaskContract {
  @Transform(trimTaskTitle)
  @IsString({ message: 'Название должно быть строкой' })
  @Length(1, 200, { message: 'Название должно содержать от 1 до 200 символов' })
  @Matches(/^[^\r\n]*$/, { message: 'Название не должно содержать переносы строк' })
  public title: string;

  @IsEnum(TaskType, { message: 'Некорректный тип задачи' })
  public type: TaskType;

  @ValidateIf((dto: CreateTaskDto) => dto.stage !== undefined)
  @IsEnum(Stage, { message: 'Некорректный этап' })
  public stage?: Stage;

  @ValidateIf((dto: CreateTaskDto) => dto.priority !== undefined)
  @IsEnum(Priority, { message: 'Некорректный приоритет' })
  public priority?: Priority;

  @ValidateIf((dto: CreateTaskDto) => dto.description !== undefined)
  @IsString({ message: 'Описание должно быть строкой' })
  @MaxLength(10_000, { message: 'Описание должно содержать не более 10000 символов' })
  public description?: string;

  @ValidateIf((dto: CreateTaskDto) => dto.assigneeId !== undefined)
  @IsUUID('all', { message: 'Некорректный идентификатор исполнителя' })
  public assigneeId?: string;

  @ValidateIf((dto: CreateTaskDto) => dto.deadline !== undefined)
  @Matches(TASK_DEADLINE, {
    message: 'Укажите дату, время и часовой пояс срока в формате ISO 8601',
  })
  @IsDateString({ strict: true, strictSeparator: true }, { message: 'Некорректный срок' })
  public deadline?: string;

  @ValidateIf((dto: CreateTaskDto) => dto.beforeId !== undefined)
  @IsUUID('all', { message: 'Некорректный идентификатор следующей задачи' })
  public beforeId?: string;

  @ValidateIf((dto: CreateTaskDto) => dto.afterId !== undefined)
  @IsUUID('all', { message: 'Некорректный идентификатор предыдущей задачи' })
  public afterId?: string;
}
