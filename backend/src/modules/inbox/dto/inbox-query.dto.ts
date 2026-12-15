import { IsEnum, IsOptional } from 'class-validator';

import { InboxStatus } from '@hlopushka/shared';

/** Параметры фильтрации списка материалов «Пачки» проекта. */
export class InboxQueryDto {
  @IsOptional()
  @IsEnum(InboxStatus, { message: 'Некорректный статус материала' })
  public status?: InboxStatus;
}
