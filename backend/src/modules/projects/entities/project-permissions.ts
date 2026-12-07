import { ProjectAction, StudioRole } from '@hlopushka/shared';

/** Матрица прав FR-011: руководитель студии может всё, участник — смотреть и перемещать задачи. */
const MATRIX: Readonly<Record<StudioRole, ReadonlySet<ProjectAction>>> = {
  [StudioRole.HEAD]: new Set([ProjectAction.VIEW, ProjectAction.MOVE_TASKS, ProjectAction.MANAGE_TASKS, ProjectAction.MANAGE]),
  [StudioRole.MEMBER]: new Set([ProjectAction.VIEW, ProjectAction.MOVE_TASKS]),
};

/**
 * Права по роли в студии (FR-011). Единственное место, где записана матрица
 * «роль → действие»; её используют guard'ы студий и проектов.
 */
export class ProjectPermissions {
  /** Разрешено ли роли действие. */
  public static can(role: StudioRole, action: ProjectAction): boolean {
    return MATRIX[role].has(action);
  }

  /** Все действия, разрешённые роли. */
  public static allowedActions(role: StudioRole): ProjectAction[] {
    return [...MATRIX[role]];
  }
}
