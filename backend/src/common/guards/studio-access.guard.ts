import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { ProjectAction } from '@hlopushka/shared';

import { AccessDeniedException, ErrorCodes, NotFoundException } from '@/core/exceptions';

import { AuthenticatedRequest } from '@/common/decorators/current-user.decorator';

import { roleForbidden, UUID } from './access.utils';
import { IStudioAccessResolver, STUDIO_ACCESS_RESOLVER, StudioMembership } from './studio-access.interface';

/** Ключ метаданных с требуемым действием. */
export const STUDIO_ACTION_KEY = 'studioAction';

/** Запрос после `StudioAccessGuard`. */
export interface StudioRequest extends AuthenticatedRequest {
  studioMembership?: StudioMembership;
}

/**
 * Проверка доступа к студии из маршрута `/studios/:studioId/...` (FR-007, FR-011).
 *
 * 1. Студии нет или id некорректный → `NotFoundException` `STUDIO_NOT_FOUND` (404).
 * 2. Пользователь не состоит в студии → `AccessDeniedException` `STUDIO_ACCESS_DENIED` (403).
 * 3. Роли не разрешено действие → `AccessDeniedException` `ROLE_FORBIDDEN` (403).
 */
@Injectable()
export class StudioAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(STUDIO_ACCESS_RESOLVER) private readonly resolver: IStudioAccessResolver,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const action = this.reflector.getAllAndOverride<ProjectAction | undefined>(STUDIO_ACTION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest<StudioRequest>();
    const studioId = (request.params as Record<string, string | undefined>).studioId;
    const userId = request.user?.id;

    if (!action || !studioId || !userId) {
      throw new AccessDeniedException('Доступ запрещён', null, ErrorCodes.STUDIO_ACCESS_DENIED);
    }
    if (!UUID.test(studioId)) {
      throw new NotFoundException('Студия не найдена', studioId, ErrorCodes.STUDIO_NOT_FOUND);
    }

    const membership = await this.resolver.resolveStudioMembership(studioId, userId);
    if (!this.resolver.can(membership.role, action)) throw roleForbidden(membership.role, action);
    request.studioMembership = membership;
    return true;
  }
}
