import { StudioRole } from '@hlopushka/shared';

import { AccessDeniedException, ErrorCodes, NotFoundException, ValidationException } from '@/core/exceptions';
import { BoardEventBus } from '@/core/patterns/observer';

import { StudiosService } from '@/modules/studios/studios.service';

import { ProjectMember } from './entities/project-member.entity';
import { Project } from './entities/project.entity';
import { MemberDetails, ProjectsRepository } from './projects.repository';
import { ProjectsService } from './projects.service';

const STUDIO_ID = 'studio-1';
const PROJECT_ID = 'project-1';
const AT = new Date('2026-11-20T10:00:00.000Z');

/** Проект и его участники в памяти вместо БД: те же операции, что у `ProjectsRepository`. */
class FakeProjectsRepository {
  public readonly members = new Set<string>();
  public summariesFilter: string | undefined | null = null;

  public async findById(id: string): Promise<Project | null> {
    return id === PROJECT_ID ? new Project(PROJECT_ID, STUDIO_ID, 'Клип', null, null, AT, AT) : null;
  }

  public async findSummariesInStudio(_studioId: string, connectedUserId?: string): Promise<never[]> {
    this.summariesFilter = connectedUserId;
    return [];
  }

  public async findMember(projectId: string, userId: string): Promise<ProjectMember | null> {
    return this.members.has(userId) ? new ProjectMember(projectId, userId, AT) : null;
  }

  public async addMember(projectId: string, userId: string): Promise<MemberDetails> {
    this.members.add(userId);
    return { member: new ProjectMember(projectId, userId, AT), user: { id: userId, name: userId, email: `${userId}@x.ru` } };
  }

  public async removeMember(_projectId: string, userId: string): Promise<void> {
    if (!this.members.delete(userId)) throw new NotFoundException('нет', userId, ErrorCodes.MEMBER_NOT_FOUND);
  }
}

/** Роли в студии проекта. */
class FakeStudiosService {
  constructor(public readonly roles: Map<string, StudioRole>) {}

  public async findRole(_studioId: string, userId: string): Promise<StudioRole | null> {
    return this.roles.get(userId) ?? null;
  }
}

describe('ProjectsService (FR-007, FR-009, FR-011)', () => {
  let repo: FakeProjectsRepository;
  let service: ProjectsService;
  let notify: jest.SpyInstance;

  beforeEach(() => {
    repo = new FakeProjectsRepository();
    repo.members.add('anya');
    const studios = new FakeStudiosService(
      new Map([
        ['anya', StudioRole.HEAD],
        ['boss', StudioRole.HEAD],
        ['borya', StudioRole.MEMBER],
        ['vika', StudioRole.MEMBER],
      ]),
    );
    const events = new BoardEventBus();
    notify = jest.spyOn(events, 'notify');
    service = new ProjectsService(repo as unknown as ProjectsRepository, studios as unknown as StudiosService, events);
  });

  describe('listInStudio', () => {
    it('руководитель видит все проекты студии', async () => {
      await service.listInStudio({ studioId: STUDIO_ID, userId: 'anya', role: StudioRole.HEAD });
      expect(repo.summariesFilter).toBeUndefined();
    });

    it('сотрудник видит только подключённые проекты', async () => {
      await service.listInStudio({ studioId: STUDIO_ID, userId: 'borya', role: StudioRole.MEMBER });
      expect(repo.summariesFilter).toBe('borya');
    });
  });

  describe('addMember', () => {
    it('подключает сотрудника студии', async () => {
      const added = await service.addMember(PROJECT_ID, 'borya', 'anya');

      expect(added.member).toMatchObject({ projectId: PROJECT_ID, userId: 'borya' });
      expect(repo.members.has('borya')).toBe(true);
      expect(notify).toHaveBeenCalledWith({
        type: 'member.added',
        projectId: PROJECT_ID,
        actorId: 'anya',
        occurredAt: expect.any(String),
        payload: added.member.toDto(added.user),
      });
    });

    it('человек не из студии → NOT_STUDIO_MEMBER', async () => {
      const act = service.addMember(PROJECT_ID, 'stranger', 'anya');
      await expect(act).rejects.toBeInstanceOf(ValidationException);
      await expect(act).rejects.toMatchObject({ code: ErrorCodes.NOT_STUDIO_MEMBER });
    });

    it('уже подключён → MEMBER_ALREADY_EXISTS', async () => {
      await expect(service.addMember(PROJECT_ID, 'anya', 'anya')).rejects.toMatchObject({ code: ErrorCodes.MEMBER_ALREADY_EXISTS });
    });

    it('проекта нет → PROJECT_NOT_FOUND', async () => {
      await expect(service.addMember('other', 'borya', 'anya')).rejects.toMatchObject({ code: ErrorCodes.PROJECT_NOT_FOUND });
    });
  });

  describe('removeMember', () => {
    it('отключает участника', async () => {
      repo.members.add('borya');
      await service.removeMember(PROJECT_ID, 'borya', 'anya');
      expect(repo.members.has('borya')).toBe(false);
      expect(notify).toHaveBeenCalledWith({
        type: 'member.removed',
        projectId: PROJECT_ID,
        actorId: 'anya',
        occurredAt: expect.any(String),
        payload: { userId: 'borya' },
      });
    });

    it('публикует идентификаторы UUID в нижнем регистре', async () => {
      repo.members.add('BORYA');

      await service.removeMember('PROJECT-1', 'BORYA', 'anya');

      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: PROJECT_ID, payload: { userId: 'borya' } }),
      );
    });

    it('не подключён → MEMBER_NOT_FOUND', async () => {
            await expect(service.removeMember(PROJECT_ID, 'vika', 'anya')).rejects.toMatchObject({ code: ErrorCodes.MEMBER_NOT_FOUND });
      expect(notify).not.toHaveBeenCalled();
    });
  });

  describe('resolveMembership', () => {
    it('руководитель студии получает доступ, даже если не подключён', async () => {
      await expect(service.resolveMembership(PROJECT_ID, 'boss')).resolves.toEqual({
        projectId: PROJECT_ID,
        studioId: STUDIO_ID,
        userId: 'boss',
        role: StudioRole.HEAD,
      });
    });

    it('подключённый сотрудник получает доступ с ролью MEMBER', async () => {
      repo.members.add('borya');
      await expect(service.resolveMembership(PROJECT_ID, 'borya')).resolves.toMatchObject({ role: StudioRole.MEMBER });
    });

    it.each(['vika', 'stranger'])('%s без доступа → PROJECT_ACCESS_DENIED', async (userId) => {
      const act = service.resolveMembership(PROJECT_ID, userId);
      await expect(act).rejects.toBeInstanceOf(AccessDeniedException);
      await expect(act).rejects.toMatchObject({ code: ErrorCodes.PROJECT_ACCESS_DENIED });
    });

    it('проекта нет → PROJECT_NOT_FOUND', async () => {
      await expect(service.resolveMembership('other', 'anya')).rejects.toMatchObject({ code: ErrorCodes.PROJECT_NOT_FOUND });
    });
  });
});
