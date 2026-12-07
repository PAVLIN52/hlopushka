import { Injectable } from '@nestjs/common';
import { Prisma, Project as ProjectRow, ProjectMember as MemberRow, User as UserRow } from '@prisma/client';

import { IRepository } from '@/core/collections';
import { ErrorCodes, NotFoundException, ValidationException } from '@/core/exceptions';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';

import { MemberUser, ProjectMember } from './entities/project-member.entity';
import { CreateProjectData, Project, UpdateProjectData } from './entities/project.entity';

/** Проект в списке студии с числом участников. */
export interface ProjectSummary {
  project: Project;
  membersCount: number;
}

/** Участник вместе с данными пользователя — для списка и ответов API. */
export interface MemberDetails {
  member: ProjectMember;
  user: MemberUser;
}

const WITH_USER = { user: { select: { id: true, name: true, email: true } } } as const;

/** Доступ к проектам и участникам в БД (реализует обобщённый `IRepository<T>`, принцип II). */
@Injectable()
export class ProjectsRepository implements IRepository<Project, CreateProjectData, UpdateProjectData> {
  constructor(private readonly prisma: PrismaService) {}

  public async findById(id: string): Promise<Project | null> {
    const row = await this.prisma.project.findUnique({ where: { id } });
    return row ? this.toProject(row) : null;
  }

  /** Создаёт проект в студии и в той же транзакции подключает к нему создателя (FR-009). */
  public async create(data: CreateProjectData): Promise<Project> {
    const row = await this.prisma.project.create({
      data: {
        studioId: data.studioId,
        title: data.title,
        description: data.description,
        dueDate: data.dueDate,
        members: { create: { userId: data.creatorId } },
      },
    });
    return this.toProject(row);
  }

  public async update(id: string, data: UpdateProjectData): Promise<Project> {
    await this.ensureExists(id);
    return this.toProject(await this.prisma.project.update({ where: { id }, data }));
  }

  public async delete(id: string): Promise<void> {
    await this.ensureExists(id);
    await this.prisma.project.delete({ where: { id } });
  }

  /**
   * Проекты студии, сначала недавно изменённые. С `connectedUserId` — только те, к которым
   * подключён этот пользователь (так видит студию сотрудник, FR-007).
   */
  public async findSummariesInStudio(studioId: string, connectedUserId?: string): Promise<ProjectSummary[]> {
    const rows = await this.prisma.project.findMany({
      where: { studioId, ...(connectedUserId ? { members: { some: { userId: connectedUserId } } } : {}) },
      include: { _count: { select: { members: true } } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({ project: this.toProject(row), membersCount: row._count.members }));
  }

  /** Подключение пользователя к проекту или `null`. */
  public async findMember(projectId: string, userId: string): Promise<ProjectMember | null> {
    const row = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } } });
    return row ? this.toMember(row) : null;
  }

  /** Участники проекта в порядке подключения. */
  public async findMembers(projectId: string): Promise<MemberDetails[]> {
    const rows = await this.prisma.projectMember.findMany({
      where: { projectId },
      include: WITH_USER,
      orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
    });
    return rows.map((row) => this.toMemberDetails(row));
  }

  /** @throws ValidationException `MEMBER_ALREADY_EXISTS`, если пара (проект, пользователь) уже есть */
  public async addMember(projectId: string, userId: string, studioId: string): Promise<MemberDetails> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Удаление сотрудника из студии удерживает FOR UPDATE на той же строке.
        await tx.$queryRaw`SELECT id FROM "Studio" WHERE id = ${studioId}::uuid FOR KEY SHARE`;
        const studioMember = await tx.studioMember.findUnique({
          where: { studioId_userId: { studioId, userId } },
          select: { userId: true },
        });
        if (!studioMember) {
          throw new ValidationException(
            'Подключить к проекту можно только сотрудника студии',
            { userId },
            ErrorCodes.NOT_STUDIO_MEMBER,
          );
        }
        const row = await tx.projectMember.create({ data: { projectId, userId }, include: WITH_USER });
        return this.toMemberDetails(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ValidationException('Пользователь уже подключён к проекту', { userId }, ErrorCodes.MEMBER_ALREADY_EXISTS);
      }
      throw error;
    }
  }

  /**
   * Отключает пользователя от проекта и в той же транзакции снимает его с задач проекта
   * (поле исполнителя → null).
   *
   * @throws NotFoundException `MEMBER_NOT_FOUND`, если он не подключён
   */
  public async removeMember(projectId: string, userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // Единый порядок блокировок со StudiosRepository и TasksRepository: Studio → ProjectMember → Task.
      await tx.$queryRaw`
        SELECT studio.id FROM "Studio" AS studio
        JOIN "Project" AS project ON project."studioId" = studio.id
        WHERE project.id = ${projectId}::uuid FOR KEY SHARE OF studio
      `;
      const { count } = await tx.projectMember.deleteMany({ where: { projectId, userId } });
      if (count === 0) throw new NotFoundException('Участник не найден', userId, ErrorCodes.MEMBER_NOT_FOUND);
      await tx.task.updateMany({
        where: { projectId, assigneeId: userId },
        data: { assigneeId: null, version: { increment: 1 } },
      });
      await tx.projectEventParticipant.deleteMany({
        where: { userId, event: { projectId } },
      });
    });
  }

  private async ensureExists(id: string): Promise<void> {
    if (!(await this.prisma.project.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundException('Проект не найден', id, ErrorCodes.PROJECT_NOT_FOUND);
    }
  }

  private toProject(row: ProjectRow): Project {
    return new Project(row.id, row.studioId, row.title, row.description, row.dueDate, row.createdAt, row.updatedAt);
  }

  private toMember(row: MemberRow): ProjectMember {
    return new ProjectMember(row.projectId, row.userId, row.joinedAt);
  }

  private toMemberDetails(row: MemberRow & { user: Pick<UserRow, 'id' | 'name' | 'email'> }): MemberDetails {
    return { member: this.toMember(row), user: row.user };
  }
}
