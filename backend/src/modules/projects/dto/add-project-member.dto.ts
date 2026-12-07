import { IsUUID } from 'class-validator';

import { AddProjectMemberDto as AddProjectMemberContract } from '@hlopushka/shared';

/** Тело подключения сотрудника студии к проекту (data-model.md → `ProjectMember.userId`). */
export class AddProjectMemberDto implements AddProjectMemberContract {
  @IsUUID('all', { message: 'Некорректный идентификатор пользователя' })
  public userId: string;
}
