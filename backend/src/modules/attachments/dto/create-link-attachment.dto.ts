import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, Length } from 'class-validator';

import { CreateExternalLinkAttachmentDto } from '@hlopushka/shared';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** Тело запроса на прикрепление внешней ссылки к проекту, задаче или материалу. */
export class CreateLinkAttachmentDto implements CreateExternalLinkAttachmentDto {
  @Transform(trimString)
  @IsString({ message: 'Название ссылки должно быть строкой' })
  @Length(1, 255, { message: 'Название ссылки должно содержать от 1 до 255 символов' })
  public name: string;

  @Transform(trimString)
  @IsString({ message: 'Ссылка должна быть строкой' })
  @Length(1, 1000, { message: 'Ссылка должна содержать от 1 до 1000 символов' })
  public url: string;

  @IsOptional()
  @IsUUID('4', { message: 'Идентификатор задачи должен быть валидным UUID v4' })
  public taskId?: string;

  @IsOptional()
  @IsUUID('4', { message: 'Идентификатор материала должен быть валидным UUID v4' })
  public inboxItemId?: string;
}
