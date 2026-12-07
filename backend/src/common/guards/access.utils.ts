import { ProjectAction, StudioRole } from '@hlopushka/shared';

import { AccessDeniedException, ErrorCodes } from '@/core/exceptions';

/** Формат UUID: идентификаторы с другим форматом заведомо не существуют. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Отказ «действие доступно только руководителю студии» (`403 ROLE_FORBIDDEN`). */
export function roleForbidden(role: StudioRole, action: ProjectAction): AccessDeniedException {
  return new AccessDeniedException('Это действие доступно только руководителю студии', { role, action }, ErrorCodes.ROLE_FORBIDDEN);
}
