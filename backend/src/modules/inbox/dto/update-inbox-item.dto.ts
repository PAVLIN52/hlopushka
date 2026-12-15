import { Transform } from 'class-transformer';
import { IsEnum, IsString, Length, MaxLength, ValidateIf } from 'class-validator';

import { InboxStatus, UpdateInboxItemDto as UpdateInboxItemContract } from '@hlopushka/shared';

import { trimInboxString } from './create-inbox-item.dto';

/** Тело запроса на частичное обновление материала в «Пачке». */
export class UpdateInboxItemDto implements UpdateInboxItemContract {
  @ValidateIf((_: UpdateInboxItemDto, value: unknown) => value !== undefined)
  @Transform(trimInboxString)
  @IsString({ message: 'Название материала должно быть строкой' })
  @Length(1, 200, { message: 'Название материала должно содержать от 1 до 200 символов' })
  public title?: string;

  @ValidateIf((_: UpdateInboxItemDto, value: unknown) => value !== undefined && value !== null)
  @IsString({ message: 'Краткое описание должно быть строкой' })
  @MaxLength(1000, { message: 'Краткое описание должно содержать не более 1000 символов' })
  public summary?: string | null;

  @ValidateIf((_: UpdateInboxItemDto, value: unknown) => value !== undefined && value !== null)
  @IsString({ message: 'Текст материала должен быть строкой' })
  @MaxLength(10000, { message: 'Текст материала должен содержать не более 10000 символов' })
  public rawText?: string | null;

  @ValidateIf((_: UpdateInboxItemDto, value: unknown) => value !== undefined)
  @IsEnum(InboxStatus, { message: 'Некорректный статус материала' })
  public status?: InboxStatus;
}
