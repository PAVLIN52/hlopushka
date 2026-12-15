import { IsOptional, IsUUID } from 'class-validator';

/** Параметры фильтрации списка вложений проекта. */
export class AttachmentsQueryDto {
  @IsOptional()
  @IsUUID('4', { message: 'Параметр taskId должен быть валидным UUID v4' })
  public taskId?: string;

  @IsOptional()
  @IsUUID('4', { message: 'Параметр inboxItemId должен быть валидным UUID v4' })
  public inboxItemId?: string;
}
