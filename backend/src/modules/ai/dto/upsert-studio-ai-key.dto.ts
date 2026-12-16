import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

import {
  ALLOWED_GEMINI_MODELS,
  AllowedGeminiModel,
  UpsertStudioAiKeyDto,
} from '@hlopushka/shared';

/** Тело запроса на привязку или обновление собственного Gemini API-ключа студии (BYOK). */
export class UpsertStudioAiKeyRequestDto implements UpsertStudioAiKeyDto {
  @IsString({ message: 'API-ключ должен быть строкой' })
  @IsNotEmpty({ message: 'Укажите API-ключ Gemini' })
  @MinLength(10, { message: 'API-ключ Gemini слишком короткий' })
  @MaxLength(256, { message: 'API-ключ Gemini слишком длинный' })
  public apiKey!: string;

  @IsOptional()
  @IsIn([...ALLOWED_GEMINI_MODELS], {
    message: 'Выбрана неподдерживаемая модель Gemini',
  })
  public model?: AllowedGeminiModel;
}
