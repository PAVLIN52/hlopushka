import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length, MaxLength } from 'class-validator';

import { CreateInboxItemDto as CreateInboxItemContract } from '@hlopushka/shared';

/** Обрезает пробелы по краям строкового поля перед валидацией. */
export const trimInboxString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** Тело запроса на добавление материала вручную в «Пачку» проекта. */
export class CreateInboxItemDto implements CreateInboxItemContract {
  @Transform(trimInboxString)
  @IsString({ message: 'Название материала должно быть строкой' })
  @Length(1, 200, { message: 'Название материала должно содержать от 1 до 200 символов' })
  public title: string;

  @IsOptional()
  @IsString({ message: 'Краткое описание должно быть строкой' })
  @MaxLength(1000, { message: 'Краткое описание должно содержать не более 1000 символов' })
  public summary?: string;

  @IsOptional()
  @IsString({ message: 'Текст материала должен быть строкой' })
  @MaxLength(10000, { message: 'Текст материала должен содержать не более 10000 символов' })
  public rawText?: string;

  @IsOptional()
  @Transform(trimInboxString)
  @IsString({ message: 'Отправитель должен быть строкой' })
  @MaxLength(200, { message: 'Поле отправителя должно содержать не более 200 символов' })
  public sender?: string;

  @IsOptional()
  @Transform(trimInboxString)
  @IsString({ message: 'Внешняя ссылка должна быть строкой' })
  @MaxLength(1000, { message: 'Внешняя ссылка должна содержать не более 1000 символов' })
  public externalUrl?: string;

  @IsOptional()
  @Transform(trimInboxString)
  @IsString({ message: 'Название ссылки должно быть строкой' })
  @MaxLength(255, { message: 'Название ссылки должно содержать не более 255 символов' })
  public externalLinkName?: string;
}
