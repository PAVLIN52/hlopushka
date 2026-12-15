import { Transform } from 'class-transformer';
import { IsOptional, IsUUID } from 'class-validator';

const emptyToUndefined = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/** Необязательные привязки файла к задаче и/или материалу при multipart-загрузке. */
export class UploadAttachmentDto {
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID('4', { message: 'Идентификатор задачи должен быть валидным UUID v4' })
  public taskId?: string;

  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID('4', { message: 'Идентификатор материала должен быть валидным UUID v4' })
  public inboxItemId?: string;
}
