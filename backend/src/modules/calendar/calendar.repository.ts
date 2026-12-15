import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { Stage } from '@hlopushka/shared';

import { ErrorCodes, NotFoundException } from '@/core/exceptions';

import { PrismaService } from '@/infrastructure/prisma/prisma.service';

/** Минимальные данные владельца токена для заголовка персонального `.ics`-фида. */
export interface ICalendarFeedUser {
  id: string;
  name: string;
  email: string;
}

/** Данные смены/события проекта, попадающего в персональный `.ics`-фид. */
export interface ICalendarFeedEvent {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  startAt: Date;
  endAt: Date;
  allDay: boolean;
  sequence: number;
  project: { id: string; title: string };
}

/** Данные задачи с дедлайном, попадающей в персональный `.ics`-фид. */
export interface ICalendarFeedTask {
  id: string;
  title: string;
  description: string | null;
  stage: Stage;
  deadline: Date;
  version: number;
  project: { id: string; title: string };
}

/** Дата сдачи проекта, попадающая в персональный `.ics`-фид участника. */
export interface ICalendarFeedProjectDue {
  id: string;
  title: string;
  dueDate: Date;
}

/** Набор смен, дедлайнов задач и дат сдачи проектов для сборки персонального `.ics`-фида. */
export interface ICalendarFeedData {
  events: ICalendarFeedEvent[];
  tasks: ICalendarFeedTask[];
  projectDueDates?: ICalendarFeedProjectDue[];
}

/**
 * Доступ к данным персональной календарной подписки (`calendarToken`) и выборке
 * смен/дедлайнов для `.ics`-фида пользователя.
 */
@Injectable()
export class CalendarRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Возвращает текущий `calendarToken` пользователя или `null`, если он ещё не выпускался. */
  public async findUserToken(userId: string): Promise<string | null> {
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { calendarToken: true },
    });
    return row?.calendarToken ?? null;
  }

  /**
   * Атомарно записывает `calendarToken`, только если поле ещё равно `null`,
   * затем читает актуальное значение — защищает от гонки двух одновременных первых запросов.
   */
  public async setUserTokenIfNull(userId: string, token: string): Promise<string> {
    await this.prisma.user.updateMany({
      where: { id: userId, calendarToken: null },
      data: { calendarToken: token },
    });

    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { calendarToken: true },
    });

    if (!row || !row.calendarToken) {
      throw new NotFoundException('Пользователь не найден', userId, ErrorCodes.USER_NOT_FOUND);
    }

    return row.calendarToken;
  }

  /** Безусловно заменяет `calendarToken` пользователя на новый токен. */
  public async rotateUserToken(userId: string, token: string): Promise<string> {
    try {
      const updated = await this.prisma.user.update({
        where: { id: userId },
        data: { calendarToken: token },
        select: { calendarToken: true },
      });
      return updated.calendarToken ?? token;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new NotFoundException('Пользователь не найден', userId, ErrorCodes.USER_NOT_FOUND);
      }
      throw error;
    }
  }

  /** Находит пользователя по криптостойкому токену `.ics`-подписки. */
  public async findUserByCalendarToken(token: string): Promise<ICalendarFeedUser | null> {
    return this.prisma.user.findUnique({
      where: { calendarToken: token },
      select: { id: true, name: true, email: true },
    });
  }

  /**
   * Загружает строго изолированные данные персонального `.ics`-фида пользователя:
   * - только `ProjectEvent`, где пользователь явно привязан в `participants` И состоит в проекте;
   * - только `Task`, где пользователь назначен исполнителем (`assigneeId`), задан `deadline` И он состоит в проекте.
   */
  public async findFeedDataForUser(userId: string): Promise<ICalendarFeedData> {
    const [events, rawTasks, rawProjects] = await Promise.all([
      this.prisma.projectEvent.findMany({
        where: {
          participants: { some: { userId } },
          project: { members: { some: { userId } } },
        },
        select: {
          id: true,
          title: true,
          description: true,
          location: true,
          startAt: true,
          endAt: true,
          allDay: true,
          sequence: true,
          project: { select: { id: true, title: true } },
        },
        orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.task.findMany({
        where: {
          assigneeId: userId,
          deadline: { not: null },
          project: { members: { some: { userId } } },
        },
        select: {
          id: true,
          title: true,
          description: true,
          stage: true,
          deadline: true,
          version: true,
          project: { select: { id: true, title: true } },
        },
        orderBy: [{ deadline: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.project.findMany({
        where: {
          dueDate: { not: null },
          members: { some: { userId } },
        },
        select: {
          id: true,
          title: true,
          dueDate: true,
        },
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
      }),
    ]);

    const tasks: ICalendarFeedTask[] = rawTasks
      .filter((task): task is typeof task & { deadline: Date } => task.deadline !== null)
      .map((task) => ({
        id: task.id,
        title: task.title,
        description: task.description,
        stage: task.stage as Stage,
        deadline: task.deadline,
        version: task.version,
        project: task.project,
      }));

    const projectDueDates: ICalendarFeedProjectDue[] = rawProjects
      .filter((project): project is typeof project & { dueDate: Date } => project.dueDate !== null)
      .map((project) => ({
        id: project.id,
        title: project.title,
        dueDate: project.dueDate,
      }));

    return { events, tasks, projectDueDates };
  }
}
