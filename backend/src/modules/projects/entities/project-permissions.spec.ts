import { ProjectAction, StudioRole } from '@hlopushka/shared';

import { ProjectPermissions } from './project-permissions';

/** Матрица прав из спецификации (FR-011): строка — роль в студии, значения — разрешённые действия. */
const EXPECTED: Record<StudioRole, ProjectAction[]> = {
  [StudioRole.HEAD]: [ProjectAction.VIEW, ProjectAction.MOVE_TASKS, ProjectAction.MANAGE_TASKS, ProjectAction.MANAGE],
  [StudioRole.MEMBER]: [ProjectAction.VIEW, ProjectAction.MOVE_TASKS],
};

describe('ProjectPermissions (матрица FR-011)', () => {
  const cases = Object.values(StudioRole).flatMap((role) =>
    Object.values(ProjectAction).map((action) => [role, action, EXPECTED[role].includes(action)] as const),
  );

  it.each(cases)('%s → %s: %s', (role, action, allowed) => {
    expect(ProjectPermissions.can(role, action)).toBe(allowed);
  });

  it('allowedActions возвращает ровно разрешённые действия', () => {
    for (const role of Object.values(StudioRole)) {
      expect([...ProjectPermissions.allowedActions(role)].sort()).toEqual([...EXPECTED[role]].sort());
    }
  });
});
