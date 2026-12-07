import { Injectable } from '@nestjs/common';
import { Prisma, Studio as StudioRow, StudioMember as MemberRow, User as UserRow } from '@prisma/client';

import { StudioRole } from '@hlopushka/shared';

import { IRepository } from '@/core/collections';
import { ErrorCodes, NotFoundException, ValidationException } from '@/core/exceptions';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';

import { StudioMember, StudioMemberUser } from './entities/studio-member.entity';
import { CreateStudioData, Studio, UpdateStudioData } from './entities/studio.entity';

/** Студия в списке пользователя: его роль, число сотрудников и видимых ему проектов. */
export interface StudioSummary {
  studio: Studio;
  myRole: StudioRole;
  membersCount: number;
  projectsCount: number;
}

/** Сотрудник вместе с данными пользователя — для списка и ответов API. */
export interface StudioMemberDetails {
  member: StudioMember;
  user: StudioMemberUser;
}

/**
 * Операции с сотрудниками одной студии внутри транзакции `changeMembers`. Пока она идёт,
 * другие изменения состава этой студии ждут, поэтому проверка «последнего руководителя»
 * не ломается при одновременных запросах.
 */
export interface IStudioMembersTransaction {
  findMember(userId: string): Promise<StudioMember | null>;
  countHeads(): Promise<number>;
  findProjectIds(connectedUserId?: string): Promise<string[]>;
  updateRole(userId: string, role: StudioRole): Promise<StudioMemberDetails>;
  /**
   * Удаляет сотрудника из студии, отключает его от всех её проектов и снимает с задач в них
   * (поле исполнителя → null, FR-008).
   */
  removeMember(userId: string): Promise<void>;
}

const WITH_USER = { user: { select: { id: true, name: true, email: true } } } as const;

/** Доступ к студиям и их сотрудникам в БД (реализует обобщённый `IRepository<T>`, принцип II). */
@Injectable()
export class StudiosRepository implements IRepository<Studio, CreateStudioData, UpdateStudioData> {
  constructor(private readonly prisma: PrismaService) {}

  public async findById(id: string): Promise<Studio | null> {
    const row = await this.prisma.studio.findUnique({ where: { id } });
    return row ? this.toStudio(row) : null;
  }

  /** Создаёт студию и в той же транзакции делает создателя руководителем (FR-006). */
  public async create(data: CreateStudioData): Promise<Studio> {
    const row = await this.prisma.studio.create({
      data: { name: data.name, members: { create: { userId: data.headId, role: StudioRole.HEAD } } },
    });
    return this.toStudio(row);
  }

  public async update(id: string, data: UpdateStudioData): Promise<Studio> {
    await this.ensureExists(id);
    return this.toStudio(await this.prisma.studio.update({ where: { id }, data }));
  }

  public async delete(id: string): Promise<void> {
    await this.ensureExists(id);
    await this.prisma.studio.delete({ where: { id } });
  }

  /**
   * Студии, где пользователь состоит (FR-007), в порядке вступления. `projectsCount` —
   * сколько проектов он видит: руководитель — все, сотрудник — подключённые.
   */
  public async findSummariesForUser(userId: string): Promise<StudioSummary[]> {
    const rows = await this.prisma.studioMember.findMany({
      where: { userId },
      include: { studio: { include: { _count: { select: { members: true, projects: true } } } } },
      orderBy: [{ joinedAt: 'asc' }, { studioId: 'asc' }],
    });
    const connected = await this.prisma.project.groupBy({
      by: ['studioId'],
      where: { studioId: { in: rows.map((r) => r.studioId) }, members: { some: { userId } } },
      _count: { _all: true },
    });
    const connectedCount = new Map(connected.map((g) => [g.studioId, g._count._all]));

    return rows.map((row) => {
      const myRole = row.role as StudioRole;
      return {
        studio: this.toStudio(row.studio),
        myRole,
        membersCount: row.studio._count.members,
        projectsCount: myRole === StudioRole.HEAD ? row.studio._count.projects : (connectedCount.get(row.studioId) ?? 0),
      };
    });
  }

  /** Членство пользователя в студии или `null`. */
  public async findMember(studioId: string, userId: string): Promise<StudioMember | null> {
    const row = await this.prisma.studioMember.findUnique({ where: { studioId_userId: { studioId, userId } } });
    return row ? this.toMember(row) : null;
  }

  /** Сотрудники студии в порядке добавления. */
  public async findMembers(studioId: string): Promise<StudioMemberDetails[]> {
    const rows = await this.prisma.studioMember.findMany({
      where: { studioId },
      include: WITH_USER,
      orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
    });
    return rows.map((row) => this.toMemberDetails(row));
  }

  /** @throws ValidationException `MEMBER_ALREADY_EXISTS`, если пара (студия, пользователь) уже есть */
  public async addMember(studioId: string, userId: string, role: StudioRole): Promise<StudioMemberDetails> {
    try {
      const row = await this.prisma.studioMember.create({ data: { studioId, userId, role }, include: WITH_USER });
      return this.toMemberDetails(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ValidationException('Пользователь уже состоит в студии', { userId }, ErrorCodes.MEMBER_ALREADY_EXISTS);
      }
      throw error;
    }
  }

  /**
   * Выполняет `work` в транзакции, заблокировав строку студии (`SELECT … FOR UPDATE`):
   * изменения состава одной студии идут строго по очереди. Исключение из `work`
   * откатывает транзакцию.
   */
  public async changeMembers<T>(studioId: string, work: (members: IStudioMembersTransaction) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Studio" WHERE id = ${studioId}::uuid FOR UPDATE`;
      const where = (userId: string) => ({ studioId_userId: { studioId, userId } });

      return work({
        findMember: async (userId) => {
          const row = await tx.studioMember.findUnique({ where: where(userId) });
          return row ? this.toMember(row) : null;
        },
        countHeads: () => tx.studioMember.count({ where: { studioId, role: StudioRole.HEAD } }),
        findProjectIds: async (connectedUserId) => {
          const projects = await tx.project.findMany({
            where: { studioId, ...(connectedUserId ? { members: { some: { userId: connectedUserId } } } : {}) },
            select: { id: true },
          });
          return projects.map(({ id }) => id);
        },
        updateRole: async (userId, role) =>
          this.toMemberDetails(await tx.studioMember.update({ where: where(userId), data: { role }, include: WITH_USER })),
        removeMember: async (userId) => {
          // Единый порядок блокировок с ProjectsRepository и TasksRepository: Studio → ProjectMember → Task.
          await tx.projectMember.deleteMany({ where: { userId, project: { studioId } } });
          await tx.task.updateMany({
            where: { project: { studioId }, assigneeId: userId },
            data: { assigneeId: null, version: { increment: 1 } },
          });
          await tx.projectEventParticipant.deleteMany({
            where: { userId, event: { project: { studioId } } },
          });
          await tx.studioMember.delete({ where: where(userId) });
        },
      });
    });
  }

  private async ensureExists(id: string): Promise<void> {
    if (!(await this.prisma.studio.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundException('Студия не найдена', id, ErrorCodes.STUDIO_NOT_FOUND);
    }
  }

  private toStudio(row: StudioRow): Studio {
    return new Studio(row.id, row.name, row.createdAt, row.updatedAt);
  }

  private toMember(row: MemberRow): StudioMember {
    return new StudioMember(row.studioId, row.userId, row.role as StudioRole, row.joinedAt);
  }

  private toMemberDetails(row: MemberRow & { user: Pick<UserRow, 'id' | 'name' | 'email'> }): StudioMemberDetails {
    return { member: this.toMember(row), user: row.user };
  }
}
