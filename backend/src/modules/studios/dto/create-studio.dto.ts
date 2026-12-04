import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';

import { CreateStudioDto as CreateStudioContract } from '@hlopushka/shared';

export const trim = ({ value }: { value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

/** Тело создания студии (data-model.md → `Studio.name`). */
export class CreateStudioDto implements CreateStudioContract {
  @Transform(trim)
  @IsString({ message: 'Название студии должно быть строкой' })
  @Length(1, 100, { message: 'Название студии должно содержать от 1 до 100 символов' })
  public name: string;
}
