import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { Priority, RsvpStatus, Stage, TaskType } from '@hlopushka/shared';

import { IRepository } from '@/core/collections';
import { ErrorCodes, NotFoundException } from '@/core/exceptions';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';

import {
  CalendarTaskDeadlineRecord,
  CreateProjectEventData,
  DateRangeFilter,
  ProjectEventRecord,
  StudioProjectSummary,
  UpdateProjectEventData,
} from './entities/project-event.entity';

const EVENT_INCLUDE = {
  project: { select: { id: true, title: true } },
  createdBy: { select: { id: true, name: true, email: true } },
  participants: {
    include: { user: { select: { id: true, name: true, email: true } } },
    orderBy: { userId: 'asc' as const },
  },
} as const;

type ProjectEventRow = Prisma.ProjectEventGetPayload<{ include: typeof EVENT_INCLUDE }>;

const TASK_DEADLINE_INCLUDE = {
  project: { select: { id: true, title: true } },
  assignee: { select: { id: true, name: true } },
} as const;

/**
 * Доступ к событиям проекта, участникам RSVP и сводным данным календаря студии в БД.
 * Реализует обобщённый интерфейс `IRepository<ProjectEventRecord>` (принцип II).
 */
@Injectable()
export class EventsRepository
  implements IRepository<ProjectEventRecord, CreateProjectEventData, UpdateProjectEventData>
{
  constructor(private readonly prisma: PrismaService) {}

  public async findById(id: string): Promise<ProjectEventRecord | null> {
    const row = await this.prisma.projectEvent.findUnique({
      where: { id },
      include: EVENT_INCLUDE,
    });
    return row ? this.toRecord(row) : null;
  }

  /** Ищет событие строго внутри указанного проекта. */
  public async findByIdInProject(projectId: string, eventId: string): Promise<ProjectEventRecord | null> {
    const row = await this.prisma.projectEvent.findFirst({
      where: { id: eventId, projectId },
      include: EVENT_INCLUDE,
    });
    return row ? this.toRecord(row) : null;
  }

  /** Возвращает события одного проекта с опциональной фильтрацией по пересечению диапазона `[from, to]`. */
  public async findByProject(projectId: string, range?: DateRangeFilter): Promise<ProjectEventRecord[]> {
    const rows = await this.prisma.projectEvent.findMany({
      where: {
        projectId,
        ...this.buildEventRangeWhere(range),
      },
      include: EVENT_INCLUDE,
      orderBy: [{ startAt: 'asc' }, { endAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => this.toRecord(row));
  }

  /** Возвращает события по набору проектов с опциональной фильтрацией по диапазону `[from, to]`. */
  public async findByProjects(projectIds: string[], range?: DateRangeFilter): Promise<ProjectEventRecord[]> {
    if (projectIds.length === 0) return [];

    const rows = await this.prisma.projectEvent.findMany({
      where: {
        projectId: { in: projectIds },
        ...this.buildEventRangeWhere(range),
      },
      include: EVENT_INCLUDE,
      orderBy: [{ startAt: 'asc' }, { endAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => this.toRecord(row));
  }

  /** Возвращает задачи с заданным дедлайном по набору проектов в диапазоне `[from, to]`. */
  public async findTaskDeadlinesByProjects(
    projectIds: string[],
    range?: DateRangeFilter,
  ): Promise<CalendarTaskDeadlineRecord[]> {
    if (projectIds.length === 0) return [];

    const deadlineFilter: Prisma.DateTimeNullableFilter = { not: null };
    if (range?.from) deadlineFilter.gte = range.from;
    if (range?.to) deadlineFilter.lte = range.to;

    const rows = await this.prisma.task.findMany({
      where: {
        projectId: { in: projectIds },
        deadline: deadlineFilter,
      },
      include: TASK_DEADLINE_INCLUDE,
      orderBy: [{ deadline: 'asc' }, { id: 'asc' }],
    });

    return rows
      .filter((row): row is typeof row & { deadline: Date } => row.deadline !== null)
      .map((row) => ({
        id: row.id,
        projectId: row.projectId,
        projectTitle: row.project.title,
        title: row.title,
        stage: row.stage as Stage,
        type: row.type as TaskType,
        priority: row.priority as Priority,
        deadline: row.deadline,
        assignee: row.assignee ? { id: row.assignee.id, name: row.assignee.name } : null,
      }));
  }

  /**
   * Возвращает проекты студии, доступные пользователю:
   * руководитель (`isHead: true`) видит все проекты студии, сотрудник — только подключённые.
   */
  public async findAccessibleStudioProjects(
    studioId: string,
    userId: string,
    isHead: boolean,
  ): Promise<StudioProjectSummary[]> {
    return this.prisma.project.findMany({
      where: {
        studioId,
        ...(isHead ? {} : { members: { some: { userId } } }),
      },
      select: { id: true, title: true, dueDate: true },
      orderBy: [{ title: 'asc' }, { id: 'asc' }],
    });
  }

  /** Создаёт событие проекта вместе с начальными участниками со статусом `PENDING`. */
  public async create(data: CreateProjectEventData): Promise<ProjectEventRecord> {
    const row = await this.prisma.projectEvent.create({
      data: {
        projectId: data.projectId,
        title: data.title,
        description: data.description,
        location: data.location,
        startAt: data.startAt,
        endAt: data.endAt,
        allDay: data.allDay,
        createdById: data.createdById,
        ...(data.participantIds.length > 0
          ? {
              participants: {
                create: data.participantIds.map((userId) => ({
                  userId,
                  rsvpStatus: RsvpStatus.PENDING,
                })),
              },
            }
          : {}),
      },
      include: EVENT_INCLUDE,
    });
    return this.toRecord(row);
  }

  /**
   * Атомарно обновляет событие в транзакции: при `bumpSequence: true` инкрементирует `sequence`,
   * а при передаче `participantIds` синхронизирует состав участников с сохранением RSVP у оставшихся.
   */
  public async update(id: string, data: UpdateProjectEventData): Promise<ProjectEventRecord> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.projectEvent.findUnique({
        where: { id },
        include: { participants: { select: { userId: true } } },
      });
      if (!existing) {
        throw new NotFoundException('Событие не найдено', id, ErrorCodes.EVENT_NOT_FOUND);
      }

      if (data.participantIds !== undefined) {
        const existingIds = new Set(existing.participants.map((participant) => participant.userId));
        const desiredIds = new Set(data.participantIds);

        const toRemove = [...existingIds].filter((userId) => !desiredIds.has(userId));
        const toAdd = [...desiredIds].filter((userId) => !existingIds.has(userId));

        if (toRemove.length > 0) {
          await tx.projectEventParticipant.deleteMany({
            where: { eventId: id, userId: { in: toRemove } },
          });
        }
        if (toAdd.length > 0) {
          await tx.projectEventParticipant.createMany({
            data: toAdd.map((userId) => ({
              eventId: id,
              userId,
              rsvpStatus: RsvpStatus.PENDING,
            })),
            skipDuplicates: true,
          });
        }
      }

      const row = await tx.projectEvent.update({
        where: { id },
        data: {
          ...(data.title !== undefined ? { title: data.title } : {}),
          ...(data.description !== undefined ? { description: data.description } : {}),
          ...(data.location !== undefined ? { location: data.location } : {}),
          ...(data.startAt !== undefined ? { startAt: data.startAt } : {}),
          ...(data.endAt !== undefined ? { endAt: data.endAt } : {}),
          ...(data.allDay !== undefined ? { allDay: data.allDay } : {}),
          ...(data.bumpSequence ? { sequence: { increment: 1 } } : {}),
        },
        include: EVENT_INCLUDE,
      });

      return this.toRecord(row);
    });
  }

  /** Удаляет событие проекта (участники удаляются каскадно). */
  public async delete(id: string): Promise<void> {
    const existing = await this.prisma.projectEvent.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException('Событие не найдено', id, ErrorCodes.EVENT_NOT_FOUND);
    }
    await this.prisma.projectEvent.delete({ where: { id } });
  }

  /** Обновляет RSVP-статус и время ответа участника события, возвращая актуальное событие. */
  public async updateParticipantRsvp(
    eventId: string,
    userId: string,
    rsvpStatus: RsvpStatus,
  ): Promise<ProjectEventRecord> {
    return this.prisma.$transaction(async (tx) => {
      await tx.projectEventParticipant.update({
        where: { eventId_userId: { eventId, userId } },
        data: { rsvpStatus, respondedAt: new Date() },
      });

      const row = await tx.projectEvent.findUnique({
        where: { id: eventId },
        include: EVENT_INCLUDE,
      });
      if (!row) {
        throw new NotFoundException('Событие не найдено', eventId, ErrorCodes.EVENT_NOT_FOUND);
      }

      return this.toRecord(row);
    });
  }

  private buildEventRangeWhere(range?: DateRangeFilter): Prisma.ProjectEventWhereInput {
    const where: Prisma.ProjectEventWhereInput = {};
    if (range?.from) where.endAt = { gte: range.from };
    if (range?.to) where.startAt = { lte: range.to };
    return where;
  }

  private toRecord(row: ProjectEventRow): ProjectEventRecord {
    return new ProjectEventRecord(
      row.id,
      row.projectId,
      row.project.title,
      row.title,
      row.description,
      row.location,
      row.startAt,
      row.endAt,
      row.allDay,
      {
        id: row.createdBy.id,
        name: row.createdBy.name,
        email: row.createdBy.email,
      },
      row.sequence,
      row.participants.map((participant) => ({
        userId: participant.userId,
        name: participant.user.name,
        email: participant.user.email,
        rsvpStatus: participant.rsvpStatus as RsvpStatus,
        respondedAt: participant.respondedAt,
      })),
      row.createdAt,
      row.updatedAt,
    );
  }
}
