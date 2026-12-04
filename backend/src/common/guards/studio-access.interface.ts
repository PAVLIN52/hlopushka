import { ProjectAction, StudioRole } from '@hlopushka/shared';

/** Роль текущего пользователя в студии, которую guard кладёт в запрос. */
export interface StudioMembership {
  studioId: string;
  userId: string;
  role: StudioRole;
}

/**
 * Откуда `StudioAccessGuard` узнаёт роль в студии и права (инверсия зависимостей):
 * guard из `common` зависит только от этого интерфейса, а реализует его модуль студий.
 */
export interface IStudioAccessResolver {
  /**
   * @throws NotFoundException `STUDIO_NOT_FOUND`, если студии нет
   * @throws AccessDeniedException `STUDIO_ACCESS_DENIED`, если пользователь не состоит в студии
   */
  resolveStudioMembership(studioId: string, userId: string): Promise<StudioMembership>;

  /** Разрешено ли роли действие (FR-011). */
  can(role: StudioRole, action: ProjectAction): boolean;
}

/** Токен внедрения реализации `IStudioAccessResolver`. */
export const STUDIO_ACCESS_RESOLVER = Symbol('STUDIO_ACCESS_RESOLVER');
