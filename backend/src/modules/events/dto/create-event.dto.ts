import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

import { CreateProjectEventDto } from '@hlopushka/shared';

const NO_CRLF = /^[^\r\n]*$/;

/** Обрезает пробелы по краям строкового поля перед валидацией. */
export const trimEventString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** Тело запроса на создание календарного события/смены проекта. */
export class CreateEventDto implements CreateProjectEventDto {
  @Transform(trimEventString)
  @IsString({ message: 'Название события должно быть строкой' })
  @Length(1, 200, { message: 'Название события должно содержать от 1 до 200 символов' })
  @Matches(NO_CRLF, { message: 'Название события не должно содержать переносы строк' })
  public title: string;

  @IsOptional()
  @IsString({ message: 'Описание события должно быть строкой' })
  @MaxLength(10_000, { message: 'Описание события должно содержать не более 10000 символов' })
  public description?: string;

  @IsOptional()
  @Transform(trimEventString)
  @IsString({ message: 'Локация должна быть строкой' })
  @MaxLength(300, { message: 'Локация должна содержать не более 300 символов' })
  @Matches(NO_CRLF, { message: 'Локация не должна содержать переносы строк' })
  public location?: string;

  @IsISO8601({ strict: true }, { message: 'Дата начала должна быть в формате ISO 8601' })
  public startAt: string;

  @IsISO8601({ strict: true }, { message: 'Дата окончания должна быть в формате ISO 8601' })
  public endAt: string;

  @IsOptional()
  @IsBoolean({ message: 'Флаг «Весь день» должен быть булевым значением' })
  public allDay?: boolean;

  @IsOptional()
  @IsArray({ message: 'Список участников должен быть массивом' })
  @ArrayMaxSize(50, { message: 'Список участников не может содержать более 50 человек' })
  @IsUUID('4', { each: true, message: 'Каждый идентификатор участника должен быть валидным UUID v4' })
  public participantIds?: string[];
}
