import { Transform } from 'class-transformer';
import { IsEmail, IsEnum, IsOptional } from 'class-validator';

import { AddStudioMemberDto as AddStudioMemberContract, StudioRole } from '@hlopushka/shared';

/** Тело добавления в студию по email (data-model.md → `User.email`, `StudioMember.role`). */
export class AddStudioMemberDto implements AddStudioMemberContract {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail({}, { message: 'Некорректный email' })
  public email: string;

  @IsOptional()
  @IsEnum(StudioRole, { message: 'Роль должна быть HEAD или MEMBER' })
  public role?: StudioRole;
}
