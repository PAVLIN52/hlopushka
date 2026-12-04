import { StudioDto, StudioRole } from '@hlopushka/shared';

/** Данные для создания студии; `headId` — создатель, он становится руководителем (FR-006). */
export interface CreateStudioData {
  name: string;
  headId: string;
}

/** Изменяемые поля студии. */
export interface UpdateStudioData {
  name?: string;
}

/** Студия — организация, которой принадлежат проекты (data-model.md → Studio). */
export class Studio {
  constructor(
    public readonly id: string,
    public readonly name: string,
    public readonly createdAt: Date,
    public readonly updatedAt: Date,
  ) {}

  /** Представление для ответов API с ролью текущего пользователя. */
  public toDto(myRole: StudioRole): StudioDto {
    return { id: this.id, name: this.name, myRole, createdAt: this.createdAt.toISOString() };
  }
}
