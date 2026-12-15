import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';

import { CompleteResumableUploadDto } from '@hlopushka/shared';

const emptyToUndefined = ({ value }: { value: unknown }): unknown => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

/** Тело запроса на подтверждение завершения resumable-загрузки и создание записи вложения. */
export class CompleteResumableUploadRequestDto implements CompleteResumableUploadDto {
  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString({ message: 'Идентификатор файла провайдера должен быть строкой' })
  @MaxLength(255, { message: 'Идентификатор файла провайдера не должен превышать 255 символов' })
  public providerFileId?: string;
}
