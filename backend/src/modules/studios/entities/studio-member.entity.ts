import { StudioMemberDto, StudioRole, UserDto } from '@hlopushka/shared';

import { ErrorCodes, ValidationException } from '@/core/exceptions';

/** Пользователь в карточке сотрудника. */
export type StudioMemberUser = Pick<UserDto, 'id' | 'name' | 'email'>;

/** Сотрудник студии с ролью руководителя или сотрудника (data-model.md → StudioMember). */
export class StudioMember {
  constructor(
    public readonly studioId: string,
    public readonly userId: string,
    public readonly role: StudioRole,
    public readonly joinedAt: Date,
  ) {}

  /** Руководит ли студией. */
  public isHead(): boolean {
    return this.role === StudioRole.HEAD;
  }

  /**
   * Проверяет инвариант FR-010 «в студии всегда есть руководитель» перед тем, как сотрудник
   * перестанет быть руководителем (смена роли или удаление из студии).
   *
   * @param headsCount сколько руководителей в студии сейчас, включая этого сотрудника
   * @throws ValidationException `LAST_HEAD`, если он последний руководитель
   */
  public ensureCanStopBeingHead(headsCount: number): void {
    if (this.isHead() && headsCount <= 1) {
      throw new ValidationException(
        'В студии должен остаться хотя бы один руководитель — сначала назначьте другого',
        { userId: this.userId },
        ErrorCodes.LAST_HEAD,
      );
    }
  }

  /** Представление для ответов API (`StudioMember` из contracts/rest-api.md). */
  public toDto(user: StudioMemberUser): StudioMemberDto {
    return {
      user: { id: user.id, name: user.name, email: user.email },
      role: this.role,
      joinedAt: this.joinedAt.toISOString(),
    };
  }
}
