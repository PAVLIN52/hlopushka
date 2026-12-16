import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

import { UpdateProjectEventDto } from '@hlopushka/shared';

import { trimEventString } from './create-event.dto';

const NO_CRLF = /^[^\r\n]*$/;

/** Тело запроса на частичное обновление календарного события/смены проекта. */
export class UpdateEventDto implements UpdateProjectEventDto {
  @ValidateIf((_: UpdateEventDto, value: unknown) => value !== undefined)
  @Transform(trimEventString)
  @IsString({ message: 'Название события должно быть строкой' })
  @Length(1, 200, { message: 'Название события должно содержать от 1 до 200 символов' })
  @Matches(NO_CRLF, { message: 'Название события не должно содержать переносы строк' })
  public title?: string;

  @ValidateIf((_: UpdateEventDto, value: unknown) => value !== undefined && value !== null)
  @IsString({ message: 'Описание события должно быть строкой' })
  @MaxLength(10_000, { message: 'Описание события должно содержать не более 10000 символов' })
  public description?: string | null;

  @ValidateIf((_: UpdateEventDto, value: unknown) => value !== undefined && value !== null)
  @Transform(trimEventString)
  @IsString({ message: 'Локация должна быть строкой' })
  @MaxLength(300, { message: 'Локация должна содержать не более 300 символов' })
  @Matches(NO_CRLF, { message: 'Локация не должна содержать переносы строк' })
  public location?: string | null;

  @ValidateIf((_: UpdateEventDto, value: unknown) => value !== undefined)
  @IsISO8601({ strict: true }, { message: 'Дата начала должна быть в формате ISO 8601' })
  public startAt?: string;

  @ValidateIf((_: UpdateEventDto, value: unknown) => value !== undefined)
  @IsISO8601({ strict: true }, { message: 'Дата окончания должна быть в формате ISO 8601' })
  public endAt?: string;

  @ValidateIf((_: UpdateEventDto, value: unknown) => value !== undefined)
  @IsBoolean({ message: 'Флаг «Весь день» должен быть булевым значением' })
  public allDay?: boolean;

  @ValidateIf((_: UpdateEventDto, value: unknown) => value !== undefined)
  @IsArray({ message: 'Список участников должен быть массивом' })
  @ArrayMaxSize(50, { message: 'Список участников не может содержать более 50 человек' })
  @IsUUID('4', { each: true, message: 'Каждый идентификатор участника должен быть валидным UUID v4' })
  public participantIds?: string[];
}
