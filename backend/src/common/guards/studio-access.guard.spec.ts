import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { ProjectAction, StudioRole } from '@hlopushka/shared';

import { AccessDeniedException, ErrorCodes, NotFoundException } from '@/core/exceptions';

import { StudioAccessGuard, StudioRequest } from './studio-access.guard';
import { IStudioAccessResolver, StudioMembership } from './studio-access.interface';

const STUDIO_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

/** Подставной resolver: роль задаётся тестом, права — простой таблицей. */
class FakeResolver implements IStudioAccessResolver {
  constructor(private readonly outcome: StudioRole | Error) {}

  public calls = 0;

  public async resolveStudioMembership(studioId: string, userId: string): Promise<StudioMembership> {
    this.calls += 1;
    if (this.outcome instanceof Error) throw this.outcome;
    return { studioId, userId, role: this.outcome };
  }

  public can(role: StudioRole, action: ProjectAction): boolean {
    return action === ProjectAction.VIEW || role === StudioRole.HEAD;
  }
}

function makeContext(request: Partial<StudioRequest>): ExecutionContext {
  return {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function makeGuard(resolver: IStudioAccessResolver, action: ProjectAction | undefined): StudioAccessGuard {
  const reflector = { getAllAndOverride: () => action } as unknown as Reflector;
  return new StudioAccessGuard(reflector, resolver);
}

describe('StudioAccessGuard', () => {
  const request = (studioId = STUDIO_ID): Partial<StudioRequest> =>
    ({ params: { studioId }, user: { id: USER_ID } }) as Partial<StudioRequest>;

  it('пропускает сотрудника с правом на действие и кладёт роль в запрос', async () => {
    const req = request();
    await expect(makeGuard(new FakeResolver(StudioRole.MEMBER), ProjectAction.VIEW).canActivate(makeContext(req))).resolves.toBe(true);
    expect(req.studioMembership).toEqual({ studioId: STUDIO_ID, userId: USER_ID, role: StudioRole.MEMBER });
  });

  it('сотруднику без прав руководителя → ROLE_FORBIDDEN', async () => {
    const guard = makeGuard(new FakeResolver(StudioRole.MEMBER), ProjectAction.MANAGE);
    await expect(guard.canActivate(makeContext(request()))).rejects.toMatchObject({
      code: ErrorCodes.ROLE_FORBIDDEN,
      value: { role: StudioRole.MEMBER, action: ProjectAction.MANAGE },
    });
  });

  it('пробрасывает отказ resolver (не состоит в студии / нет студии)', async () => {
    const denied = new AccessDeniedException('нет', STUDIO_ID, ErrorCodes.STUDIO_ACCESS_DENIED);
    await expect(makeGuard(new FakeResolver(denied), ProjectAction.VIEW).canActivate(makeContext(request()))).rejects.toBe(denied);
  });

  it('некорректный id → STUDIO_NOT_FOUND без обращения к БД', async () => {
    const resolver = new FakeResolver(StudioRole.HEAD);
    const promise = makeGuard(resolver, ProjectAction.VIEW).canActivate(makeContext(request('not-a-uuid')));
    await expect(promise).rejects.toBeInstanceOf(NotFoundException);
    await expect(promise).rejects.toMatchObject({ code: ErrorCodes.STUDIO_NOT_FOUND });
    expect(resolver.calls).toBe(0);
  });

  it('без требуемого действия в метаданных доступ закрыт', async () => {
    await expect(makeGuard(new FakeResolver(StudioRole.HEAD), undefined).canActivate(makeContext(request()))).rejects.toMatchObject({
      code: ErrorCodes.STUDIO_ACCESS_DENIED,
    });
  });
});
