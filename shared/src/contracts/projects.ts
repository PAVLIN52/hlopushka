import type { StudioRole } from '../enums';

import type { UserDto } from './auth';

/** Тело `POST /studios/:studioId/projects`. Дата сдачи — в формате `YYYY-MM-DD`. */
export interface CreateProjectDto {
  title: string;
  description?: string;
  dueDate?: string;
}

/** Тело `PATCH /projects/:id`. `null` очищает необязательное поле. */
export interface UpdateProjectDto {
  title?: string;
  description?: string | null;
  dueDate?: string | null;
}

/** Проект в ответах API. */
export interface ProjectDto {
  id: string;
  title: string;
  description: string | null;
  /** Дата сдачи `YYYY-MM-DD` или `null`. */
  dueDate: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Проект со студией и ролью текущего пользователя в ней (`GET /projects/:id`).
 * По `myRole` интерфейс показывает или скрывает элементы управления.
 */
export interface ProjectDetailsDto extends ProjectDto {
  studioId: string;
  myRole: StudioRole;
}

/** Элемент списка `GET /studios/:studioId/projects`. */
export interface ProjectSummaryDto extends ProjectDetailsDto {
  membersCount: number;
}

/** Участник проекта. Ролей в проекте нет: права задаёт роль в студии. */
export interface ProjectMemberDto {
  user: Pick<UserDto, 'id' | 'name' | 'email'>;
  joinedAt: string;
}

/** Тело `POST /projects/:id/members`: подключить сотрудника студии. */
export interface AddProjectMemberDto {
  userId: string;
}
