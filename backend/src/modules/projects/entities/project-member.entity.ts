import { ProjectMemberDto, UserDto } from '@hlopushka/shared';

/** Пользователь в карточке участника. */
export type MemberUser = Pick<UserDto, 'id' | 'name' | 'email'>;

/**
 * Участник проекта — сотрудник студии, подключённый к проекту (data-model.md → ProjectMember).
 * Ролей в проекте нет: права задаёт роль в студии.
 */
export class ProjectMember {
  constructor(
    public readonly projectId: string,
    public readonly userId: string,
    public readonly joinedAt: Date,
  ) {}

  /** Представление для ответов API (`ProjectMember` из contracts/rest-api.md). */
  public toDto(user: MemberUser): ProjectMemberDto {
    return {
      user: { id: user.id, name: user.name, email: user.email },
      joinedAt: this.joinedAt.toISOString(),
    };
  }
}
