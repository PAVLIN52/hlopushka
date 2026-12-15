import { Transform } from 'class-transformer';
import { IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';

import { InitResumableUploadDto } from '@hlopushka/shared';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const emptyToUndefined = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/** Тело запроса на открытие resumable-сессии прямой загрузки файла (в том числе из папки). */
export class InitResumableUploadRequestDto implements InitResumableUploadDto {
  @Transform(trimString)
  @IsString({ message: 'Имя файла должно быть строкой' })
  @IsNotEmpty({ message: 'Имя файла обязательно' })
  @MaxLength(255, { message: 'Имя файла не должно превышать 255 символов' })
  public fileName: string;

  @Transform(trimString)
  @IsString({ message: 'MIME-тип файла должен быть строкой' })
  @IsNotEmpty({ message: 'MIME-тип файла обязателен' })
  @MaxLength(150, { message: 'MIME-тип файла не должен превышать 150 символов' })
  public mimeType: string;

  @IsInt({ message: 'Размер файла должен быть целым числом в байтах' })
  @Min(1, { message: 'Размер файла должен быть больше 0 байт' })
  public sizeBytes: number;

  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID('4', { message: 'Идентификатор задачи должен быть валидным UUID v4' })
  public taskId?: string;

  @Transform(emptyToUndefined)
  @IsOptional()
  @IsUUID('4', { message: 'Идентификатор материала должен быть валидным UUID v4' })
  public inboxItemId?: string;

  @Transform(emptyToUndefined)
  @IsOptional()
  @IsString({ message: 'Относительный путь файла должен быть строкой' })
  @MaxLength(500, { message: 'Относительный путь файла не должен превышать 500 символов' })
  public relativePath?: string;
}
