import { StudioRole } from '@hlopushka/shared';

import { AccessDeniedException, ErrorCodes, NotFoundException, ValidationException } from '@/core/exceptions';
import { BoardEventBus } from '@/core/patterns/observer';

import { User } from '@/modules/users/entities/user.entity';
import { UsersService } from '@/modules/users/users.service';

import { StudioMember } from './entities/studio-member.entity';
import { Studio } from './entities/studio.entity';
import { IStudioMembersTransaction, StudioMemberDetails, StudiosRepository } from './studios.repository';
import { StudiosService } from './studios.service';

const STUDIO_ID = 'studio-1';
const JOINED_AT = new Date('2026-11-20T10:00:00.000Z');

/** Хранилище сотрудников в памяти вместо БД: те же операции, что у `StudiosRepository`. */
class FakeStudiosRepository {
  public readonly roles = new Map<string, StudioRole>();
  /** Кого убрали из студии вместе с проектами и задачами. */
  public readonly removed: string[] = [];
  public transactions = 0;
  public transactionActive = false;

  public async findById(id: string): Promise<Studio | null> {
    return id === STUDIO_ID ? new Studio(STUDIO_ID, 'Кадр', JOINED_AT, JOINED_AT) : null;
  }

  public async findMember(studioId: string, userId: string): Promise<StudioMember | null> {
    const role = studioId === STUDIO_ID ? this.roles.get(userId) : undefined;
    return role ? new StudioMember(studioId, userId, role, JOINED_AT) : null;
  }

  public async addMember(_studioId: string, userId: string, role: StudioRole): Promise<StudioMemberDetails> {
    this.roles.set(userId, role);
    return this.details(userId);
  }

  public async changeMembers<T>(studioId: string, work: (members: IStudioMembersTransaction) => Promise<T>): Promise<T> {
    this.transactions += 1;
    this.transactionActive = true;
    try {
      return await work({
        findMember: (userId) => this.findMember(studioId, userId),
        countHeads: async () => [...this.roles.values()].filter((role) => role === StudioRole.HEAD).length,
        findProjectIds: async (connectedUserId) => (connectedUserId ? ['connected'] : ['connected', 'unconnected']),
        updateRole: async (userId, role) => {
          this.roles.set(userId, role);
          return this.details(userId);
        },
        removeMember: async (userId) => {
          this.roles.delete(userId);
          this.removed.push(userId);
        },
      });
    } finally {
      this.transactionActive = false;
    }
  }

  private details(userId: string): StudioMemberDetails {
    return {
      member: new StudioMember(STUDIO_ID, userId, this.roles.get(userId) as StudioRole, JOINED_AT),
      user: { id: userId, name: userId, email: `${userId}@x.ru` },
    };
  }
}

/** Пользователи, зарегистрированные «в системе». */
class FakeUsersService {
  constructor(private readonly emails: Record<string, string>) {}

  public async getByEmail(email: string): Promise<User> {
    const id = this.emails[email];
    if (!id) throw new NotFoundException('Пользователь не найден', email, ErrorCodes.USER_NOT_FOUND);
    return new User(id, id, email, JOINED_AT);
  }
}

describe('StudiosService — состав студии (FR-008…FR-010)', () => {
  let repo: FakeStudiosRepository;
  let service: StudiosService;
  let notify: jest.SpyInstance;

  beforeEach(() => {
    repo = new FakeStudiosRepository();
    repo.roles.set('anya', StudioRole.HEAD);
    const users = new FakeUsersService({ 'borya@x.ru': 'borya', 'anya@x.ru': 'anya' });
    const events = new BoardEventBus();
    notify = jest.spyOn(events, 'notify').mockImplementation(async () => {
      expect(repo.transactionActive).toBe(false);
    });
    service = new StudiosService(repo as unknown as StudiosRepository, users as unknown as UsersService, events);
  });

  describe('addMember', () => {
    it('по умолчанию добавляет сотрудником', async () => {
      const added = await service.addMember(STUDIO_ID, { email: 'borya@x.ru' });

      expect(added.member).toMatchObject({ userId: 'borya', role: StudioRole.MEMBER });
    });

    it('можно сразу добавить руководителем', async () => {
      await service.addMember(STUDIO_ID, { email: 'borya@x.ru', role: StudioRole.HEAD });

      expect(repo.roles.get('borya')).toBe(StudioRole.HEAD);
    });

    it('незарегистрированный email → USER_NOT_FOUND', async () => {
      await expect(service.addMember(STUDIO_ID, { email: 'nobody@x.ru' })).rejects.toMatchObject({ code: ErrorCodes.USER_NOT_FOUND });
    });

    it('уже в студии → MEMBER_ALREADY_EXISTS, роль не меняется', async () => {
      const act = service.addMember(STUDIO_ID, { email: 'anya@x.ru', role: StudioRole.MEMBER });

      await expect(act).rejects.toBeInstanceOf(ValidationException);
      await expect(act).rejects.toMatchObject({ code: ErrorCodes.MEMBER_ALREADY_EXISTS });
      expect(repo.roles.get('anya')).toBe(StudioRole.HEAD);
    });
  });

  describe('changeMemberRole', () => {
    it('назначает сотрудника руководителем в транзакции', async () => {
      repo.roles.set('borya', StudioRole.MEMBER);

      const changed = await service.changeMemberRole(STUDIO_ID, 'borya', StudioRole.HEAD, 'anya');

      expect(changed.member.role).toBe(StudioRole.HEAD);
      expect(repo.transactions).toBe(1);
      expect(notify.mock.calls.map(([event]) => event.projectId)).toEqual(['connected', 'unconnected']);
      expect(notify).toHaveBeenCalledWith({
        type: 'access.changed',
        projectId: 'connected',
        actorId: 'anya',
        occurredAt: expect.any(String),
        payload: { userId: 'borya' },
      });
    });

    it('последний руководитель не может снять с себя роль → LAST_HEAD', async () => {
      await expect(service.changeMemberRole(STUDIO_ID, 'anya', StudioRole.MEMBER, 'anya')).rejects.toMatchObject({
        code: ErrorCodes.LAST_HEAD,
      });
      expect(repo.roles.get('anya')).toBe(StudioRole.HEAD);
    });

    it('руководитель может снять с себя роль, если есть второй', async () => {
      repo.roles.set('borya', StudioRole.HEAD);

      await service.changeMemberRole(STUDIO_ID, 'anya', StudioRole.MEMBER, 'anya');

      expect(repo.roles.get('anya')).toBe(StudioRole.MEMBER);
    });

    it('не публикует событие, если роль осталась прежней', async () => {
      await service.changeMemberRole(STUDIO_ID, 'anya', StudioRole.HEAD, 'anya');
      expect(notify).not.toHaveBeenCalled();
    });

    it('не в студии → MEMBER_NOT_FOUND', async () => {
      await expect(service.changeMemberRole(STUDIO_ID, 'ghost', StudioRole.HEAD, 'anya')).rejects.toMatchObject({
        code: ErrorCodes.MEMBER_NOT_FOUND,
      });
    });
  });

  describe('removeMember', () => {
    it('удаляет сотрудника вместе с участием в проектах', async () => {
      repo.roles.set('borya', StudioRole.MEMBER);

      await service.removeMember(STUDIO_ID, 'borya', 'anya');

      expect(repo.roles.has('borya')).toBe(false);
      expect(repo.removed).toEqual(['borya']);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith({
        type: 'member.removed',
        projectId: 'connected',
        actorId: 'anya',
        occurredAt: expect.any(String),
        payload: { userId: 'borya' },
      });
    });

    it('публикует удаление руководителя и для проектов без его явного участия', async () => {
      repo.roles.set('borya', StudioRole.HEAD);

      await service.removeMember(STUDIO_ID, 'borya', 'anya');

      expect(notify.mock.calls.map(([event]) => event.projectId)).toEqual(['connected', 'unconnected']);
    });

    it('последнего руководителя удалить нельзя → LAST_HEAD', async () => {
      await expect(service.removeMember(STUDIO_ID, 'anya', 'anya')).rejects.toMatchObject({ code: ErrorCodes.LAST_HEAD });
      expect(repo.roles.has('anya')).toBe(true);
      expect(notify).not.toHaveBeenCalled();
    });

    it('не в студии → MEMBER_NOT_FOUND', async () => {
      await expect(service.removeMember(STUDIO_ID, 'ghost', 'anya')).rejects.toMatchObject({ code: ErrorCodes.MEMBER_NOT_FOUND });
    });
  });

  describe('resolveStudioMembership', () => {
    it('возвращает роль сотрудника', async () => {
      await expect(service.resolveStudioMembership(STUDIO_ID, 'anya')).resolves.toEqual({
        studioId: STUDIO_ID,
        userId: 'anya',
        role: StudioRole.HEAD,
      });
    });

    it('не состоит в студии → STUDIO_ACCESS_DENIED', async () => {
      const act = service.resolveStudioMembership(STUDIO_ID, 'ghost');
      await expect(act).rejects.toBeInstanceOf(AccessDeniedException);
      await expect(act).rejects.toMatchObject({ code: ErrorCodes.STUDIO_ACCESS_DENIED });
    });

    it('студии нет → STUDIO_NOT_FOUND', async () => {
      await expect(service.resolveStudioMembership('other', 'anya')).rejects.toMatchObject({ code: ErrorCodes.STUDIO_NOT_FOUND });
    });
  });
});
