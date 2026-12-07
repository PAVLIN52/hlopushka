import { Injectable } from '@nestjs/common';

import { ProjectAction, StudioRole } from '@hlopushka/shared';

import { AccessDeniedException, ErrorCodes, NotFoundException, ValidationException } from '@/core/exceptions';
import { BoardEventBus } from '@/core/patterns/observer';

import { IStudioAccessResolver, StudioMembership } from '@/common/guards/studio-access.interface';

import { ProjectPermissions } from '@/modules/projects/entities/project-permissions';
import { UsersService } from '@/modules/users/users.service';

import { AddStudioMemberDto } from './dto/add-studio-member.dto';
import { StudioMember } from './entities/studio-member.entity';
import { Studio } from './entities/studio.entity';
import { IStudioMembersTransaction, StudioMemberDetails, StudiosRepository, StudioSummary } from './studios.repository';

/**
 * Студии и их сотрудники: создание, список, переименование, состав. Также отвечает guard'у
 * на вопрос «кто этот пользователь в студии и что ему можно» (`IStudioAccessResolver`).
 */
@Injectable()
export class StudiosService implements IStudioAccessResolver {
  constructor(
    private readonly studios: StudiosRepository,
    private readonly users: UsersService,
    private readonly events: BoardEventBus,
  ) {}

  /** Создаёт студию; создатель становится руководителем (FR-006). */
  public async create(userId: string, name: string): Promise<Studio> {
    return this.studios.create({ name, headId: userId });
  }

  /** Только студии, где пользователь состоит (FR-007). */
  public async listForUser(userId: string): Promise<StudioSummary[]> {
    return this.studios.findSummariesForUser(userId);
  }

  /** @throws NotFoundException `STUDIO_NOT_FOUND` */
  public async getById(studioId: string): Promise<Studio> {
    const studio = await this.studios.findById(studioId);
    if (!studio) throw new NotFoundException('Студия не найдена', studioId, ErrorCodes.STUDIO_NOT_FOUND);
    return studio;
  }

  /** Переименовывает студию (FR-006). */
  public async rename(studioId: string, name: string): Promise<Studio> {
    return this.studios.update(studioId, { name });
  }

  /** Сотрудники студии в порядке добавления. */
  public async listMembers(studioId: string): Promise<StudioMemberDetails[]> {
    return this.studios.findMembers(studioId);
  }

  /**
   * Добавляет зарегистрированного пользователя по email (FR-008), по умолчанию сотрудником.
   *
   * @throws NotFoundException `USER_NOT_FOUND` — с таким email никто не зарегистрирован
   * @throws ValidationException `MEMBER_ALREADY_EXISTS`
   */
  public async addMember(studioId: string, dto: AddStudioMemberDto): Promise<StudioMemberDetails> {
    const user = await this.users.getByEmail(dto.email);
    if (await this.studios.findMember(studioId, user.id)) {
      throw new ValidationException('Пользователь уже состоит в студии', { userId: user.id }, ErrorCodes.MEMBER_ALREADY_EXISTS);
    }
    return this.studios.addMember(studioId, user.id, dto.role ?? StudioRole.MEMBER);
  }

  /**
   * Назначает сотрудника руководителем или снимает с него эту роль (FR-008).
   *
   * @throws NotFoundException `MEMBER_NOT_FOUND`
   * @throws ValidationException `LAST_HEAD` — последний руководитель теряет роль (FR-010)
   */
  public async changeMemberRole(
    studioId: string,
    userId: string,
    role: StudioRole,
    actorId: string,
  ): Promise<StudioMemberDetails> {
    const { details, projectIds } = await this.studios.changeMembers(studioId, async (members) => {
      const member = await this.requireMember(members, userId);
      if (role !== StudioRole.HEAD) member.ensureCanStopBeingHead(await members.countHeads());
      const details = await members.updateRole(userId, role);
      const projectIds = member.role === role ? [] : await members.findProjectIds();
      return { details, projectIds };
    });
    await this.notifyProjects(projectIds, 'access.changed', actorId, details.member.userId);
    return details;
  }

  /**
   * Удаляет сотрудника из студии: он теряет доступ ко всем её проектам, его задачи в них
   * остаются без исполнителя (FR-008).
   *
   * @throws NotFoundException `MEMBER_NOT_FOUND`
   * @throws ValidationException `LAST_HEAD` — удаляют последнего руководителя (FR-010)
   */
  public async removeMember(studioId: string, userId: string, actorId: string): Promise<void> {
    const { projectIds, removedUserId } = await this.studios.changeMembers(studioId, async (members) => {
      const member = await this.requireMember(members, userId);
      member.ensureCanStopBeingHead(await members.countHeads());
      const projectIds = await members.findProjectIds(member.isHead() ? undefined : member.userId);
      await members.removeMember(member.userId);
      return { projectIds, removedUserId: member.userId };
    });
    await this.notifyProjects(projectIds, 'member.removed', actorId, removedUserId);
  }

  /** Роль пользователя в студии или `null`, если он в ней не состоит. */
  public async findRole(studioId: string, userId: string): Promise<StudioRole | null> {
    return (await this.studios.findMember(studioId, userId))?.role ?? null;
  }

  public async resolveStudioMembership(studioId: string, userId: string): Promise<StudioMembership> {
    const role = await this.findRole(studioId, userId);
    if (role) return { studioId, userId, role };

    await this.getById(studioId); // студии нет → 404, иначе пользователь просто в ней не состоит
    throw new AccessDeniedException('Вы не состоите в этой студии', studioId, ErrorCodes.STUDIO_ACCESS_DENIED);
  }

  public can(role: StudioRole, action: ProjectAction): boolean {
    return ProjectPermissions.can(role, action);
  }

  private async notifyProjects(
    projectIds: string[],
    type: 'access.changed' | 'member.removed',
    actorId: string,
    userId: string,
  ): Promise<void> {
    const occurredAt = new Date().toISOString();
    await Promise.all(
      projectIds.map((projectId) => this.events.notify({ type, projectId, actorId, occurredAt, payload: { userId } })),
    );
  }

  private async requireMember(members: IStudioMembersTransaction, userId: string): Promise<StudioMember> {
    const member = await members.findMember(userId);
    if (!member) throw new NotFoundException('Сотрудник не найден', userId, ErrorCodes.MEMBER_NOT_FOUND);
    return member;
  }
}
