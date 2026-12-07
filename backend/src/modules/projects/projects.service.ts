import { Injectable } from '@nestjs/common';

import { ProjectAction, StudioRole } from '@hlopushka/shared';

import { AccessDeniedException, ErrorCodes, NotFoundException, ValidationException } from '@/core/exceptions';
import { BoardEventBus } from '@/core/patterns/observer';

import { IProjectAccessResolver, ProjectMembership } from '@/common/guards/project-access.interface';
import { StudioMembership } from '@/common/guards/studio-access.interface';

import { StudiosService } from '@/modules/studios/studios.service';

import { CreateProjectDto } from './dto/create-project.dto';
import { UpdateProjectDto } from './dto/update-project.dto';
import { ProjectPermissions } from './entities/project-permissions';
import { Project } from './entities/project.entity';
import { MemberDetails, ProjectsRepository, ProjectSummary } from './projects.repository';

/**
 * Проекты студии и их участники: создание, список, просмотр, изменение, подключение
 * сотрудников. Также отвечает guard'у на вопрос «есть ли у пользователя доступ к проекту и
 * что ему можно» (`IProjectAccessResolver`).
 */
@Injectable()
export class ProjectsService implements IProjectAccessResolver {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly studios: StudiosService,
    private readonly events: BoardEventBus,
  ) {}

  /** Создаёт проект в студии; создатель подключается к нему (FR-009). */
  public async create(studioId: string, userId: string, dto: CreateProjectDto): Promise<Project> {
    return this.projects.create({
      studioId,
      title: dto.title,
      description: dto.description || null,
      dueDate: Project.parseDate(dto.dueDate) ?? null,
      creatorId: userId,
    });
  }

  /** Проекты студии: руководителю — все, сотруднику — только подключённые (FR-007). */
  public async listInStudio(membership: StudioMembership): Promise<ProjectSummary[]> {
    const connectedOnly = membership.role === StudioRole.HEAD ? undefined : membership.userId;
    return this.projects.findSummariesInStudio(membership.studioId, connectedOnly);
  }

  /** @throws NotFoundException `PROJECT_NOT_FOUND` */
  public async getById(projectId: string): Promise<Project> {
    const project = await this.projects.findById(projectId);
    if (!project) throw new NotFoundException('Проект не найден', projectId, ErrorCodes.PROJECT_NOT_FOUND);
    return project;
  }

  /** Изменяет поля проекта; пустое описание сохраняется как отсутствующее. */
  public async update(projectId: string, dto: UpdateProjectDto): Promise<Project> {
    return this.projects.update(projectId, {
      ...(dto.title !== undefined ? { title: dto.title } : {}),
      ...(dto.description !== undefined ? { description: dto.description || null } : {}),
      ...(dto.dueDate !== undefined ? { dueDate: Project.parseDate(dto.dueDate) ?? null } : {}),
    });
  }

  /** Участники проекта в порядке подключения. */
  public async listMembers(projectId: string): Promise<MemberDetails[]> {
    return this.projects.findMembers(projectId);
  }

  /**
   * Подключает к проекту сотрудника его студии (FR-009).
   *
   * @throws ValidationException `NOT_STUDIO_MEMBER` — человек не состоит в студии проекта
   * @throws ValidationException `MEMBER_ALREADY_EXISTS`
   */
  public async addMember(projectId: string, userId: string, actorId: string): Promise<MemberDetails> {
    const project = await this.getById(projectId);
    if (!(await this.studios.findRole(project.studioId, userId))) {
      throw new ValidationException(
        'Подключить к проекту можно только сотрудника студии',
        { userId },
        ErrorCodes.NOT_STUDIO_MEMBER,
      );
    }
    if (await this.projects.findMember(projectId, userId)) {
      throw new ValidationException('Пользователь уже подключён к проекту', { userId }, ErrorCodes.MEMBER_ALREADY_EXISTS);
    }
    const details = await this.projects.addMember(projectId, userId, project.studioId);
    await this.events.notify({
      type: 'member.added',
      projectId: details.member.projectId,
      actorId,
      occurredAt: new Date().toISOString(),
      payload: details.member.toDto(details.user),
    });
    return details;
  }

  /**
   * Отключает участника от проекта. Его задачи остаются в проекте без исполнителя.
   *
   * @throws NotFoundException `MEMBER_NOT_FOUND`
   */
  public async removeMember(projectId: string, userId: string, actorId: string): Promise<void> {
    await this.projects.removeMember(projectId, userId);
    await this.events.notify({
      type: 'member.removed',
      projectId: projectId.toLowerCase(),
      actorId,
      occurredAt: new Date().toISOString(),
      payload: { userId: userId.toLowerCase() },
    });
  }

  /**
   * Доступ к проекту (FR-007, FR-011): руководитель студии проекта — всегда, сотрудник —
   * только если подключён.
   */
  public async resolveMembership(projectId: string, userId: string): Promise<ProjectMembership> {
    const project = await this.getById(projectId);
    const role = await this.studios.findRole(project.studioId, userId);
    const membership = { projectId, studioId: project.studioId, userId };

    if (role === StudioRole.HEAD) return { ...membership, role };
    if (role && (await this.projects.findMember(projectId, userId))) return { ...membership, role };
    throw new AccessDeniedException('У вас нет доступа к этому проекту', projectId, ErrorCodes.PROJECT_ACCESS_DENIED);
  }

  public can(role: StudioRole, action: ProjectAction): boolean {
    return ProjectPermissions.can(role, action);
  }
}
