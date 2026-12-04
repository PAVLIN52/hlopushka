import { IsEnum } from 'class-validator';

import { StudioRole, UpdateStudioMemberRoleDto as UpdateStudioMemberRoleContract } from '@hlopushka/shared';

/** Тело смены роли сотрудника (data-model.md → `StudioMember.role`, FR-008). */
export class UpdateStudioMemberRoleDto implements UpdateStudioMemberRoleContract {
  @IsEnum(StudioRole, { message: 'Роль должна быть HEAD или MEMBER' })
  public role: StudioRole;
}
