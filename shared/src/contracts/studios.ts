import type { StudioRole } from '../enums';

import type { UserDto } from './auth';

/** Тело `POST /studios`. */
export interface CreateStudioDto {
  name: string;
}

/** Тело `PATCH /studios/:studioId`. */
export interface UpdateStudioDto {
  name: string;
}

/** Студия с ролью текущего пользователя в ней. */
export interface StudioDto {
  id: string;
  name: string;
  myRole: StudioRole;
  createdAt: string;
}

/** Элемент списка `GET /studios`. */
export interface StudioSummaryDto extends StudioDto {
  membersCount: number;
  /** Сколько проектов студии видит пользователь (FR-007). */
  projectsCount: number;
}

/** Сотрудник студии. */
export interface StudioMemberDto {
  user: Pick<UserDto, 'id' | 'name' | 'email'>;
  role: StudioRole;
  joinedAt: string;
}

/** Тело `POST /studios/:studioId/members`. Роль по умолчанию — `MEMBER`. */
export interface AddStudioMemberDto {
  email: string;
  role?: StudioRole;
}

/** Тело `PATCH /studios/:studioId/members/:userId`. */
export interface UpdateStudioMemberRoleDto {
  role: StudioRole;
}
