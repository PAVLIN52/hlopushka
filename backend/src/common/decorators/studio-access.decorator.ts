import { applyDecorators, createParamDecorator, ExecutionContext, SetMetadata, UseGuards } from '@nestjs/common';

import { ProjectAction } from '@hlopushka/shared';

import { AccessDeniedException, ErrorCodes } from '@/core/exceptions';

import { STUDIO_ACTION_KEY, StudioAccessGuard, StudioRequest } from '@/common/guards/studio-access.guard';
import { StudioMembership } from '@/common/guards/studio-access.interface';

/**
 * Требует членства в студии из маршрута и права на действие:
 * `@StudioAccess(ProjectAction.MANAGE)`.
 */
export const StudioAccess = (action: ProjectAction): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(STUDIO_ACTION_KEY, action), UseGuards(StudioAccessGuard));

/** Роль текущего пользователя в студии (доступно после `@StudioAccess`). */
export const CurrentStudioMembership = createParamDecorator((_: unknown, ctx: ExecutionContext): StudioMembership => {
  const membership = ctx.switchToHttp().getRequest<StudioRequest>().studioMembership;
  if (!membership) throw new AccessDeniedException('Доступ запрещён', null, ErrorCodes.STUDIO_ACCESS_DENIED);
  return membership;
});
