import { randomBytes } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { CalendarSubscriptionDto, Stage, STAGE_LABELS } from '@hlopushka/shared';

import { ErrorCodes, NotFoundException } from '@/core/exceptions';
import {
  CalendarExporter,
  ICalendarVEvent,
  IcsFeedExportStrategy,
  normalizeIcsSingleLine,
} from '@/core/patterns/strategy';

import { APP_CONFIG, AppConfig } from '@/config/app.config';

import {
  CalendarRepository,
  ICalendarFeedEvent,
  ICalendarFeedProjectDue,
  ICalendarFeedTask,
} from './calendar.repository';

const TOKEN_BYTE_LENGTH = 32;
const ICS_EXTENSION = '.ics';
const CALENDAR_TOKEN_PATTERN = /^[0-9a-f]{64}$/i;
const TASK_DEADLINE_DURATION_MS = 30 * 60_000;

/**
 * Сервис персональной `webcal://`-подписки и генерации публичного `.ics`-фида пользователя (US4).
 */
@Injectable()
export class CalendarService {
  private readonly exporter = new CalendarExporter(new IcsFeedExportStrategy());

  constructor(
    private readonly repository: CalendarRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Возвращает ссылки персональной подписки пользователя.
   * Если токен ещё не создан — лениво генерирует 256-битный hex-токен и атомарно сохраняет его.
   */
  public async getSubscription(userId: string): Promise<CalendarSubscriptionDto> {
    const existingToken = await this.repository.findUserToken(userId);
    if (existingToken) {
      return this.buildSubscriptionDto(existingToken);
    }

    const savedToken = await this.repository.setUserTokenIfNull(userId, this.generateToken());
    return this.buildSubscriptionDto(savedToken);
  }

  /** Перевыпускает 256-битный токен подписки; прежняя `.ics`-ссылка немедленно становится недействительной. */
  public async rotateSubscription(userId: string): Promise<CalendarSubscriptionDto> {
    const rotatedToken = await this.repository.rotateUserToken(userId, this.generateToken());
    return this.buildSubscriptionDto(rotatedToken);
  }

  /** Формирует DTO ссылок `feedUrl`, `webcalUrl` и `googleCalendarUrl` по токену подписки. */
  public buildSubscriptionDto(token: string): CalendarSubscriptionDto {
    const baseUrl = this.config.publicApiUrl.replace(/\/+$/, '');
    const feedUrl = `${baseUrl}/calendar/${token}${ICS_EXTENSION}`;
    const webcalUrl = feedUrl.replace(/^https?:\/\//i, 'webcal://');
    const googleCalendarUrl = `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcalUrl)}`;
    return { feedUrl, webcalUrl, googleCalendarUrl };
  }

  /**
   * Проверяет токен из имени файла `<token>.ics`, загружает смены и дедлайны задач пользователя
   * и сериализует их в документ RFC 5545 (`METHOD:PUBLISH`) с помощью паттерна Strategy.
   */
  public async buildUserFeedIcs(tokenFile: string): Promise<string> {
    if (!tokenFile.endsWith(ICS_EXTENSION)) {
      throw new NotFoundException('Календарь не найден', tokenFile, ErrorCodes.CALENDAR_TOKEN_INVALID);
    }

    const token = tokenFile.slice(0, -ICS_EXTENSION.length);
    if (!CALENDAR_TOKEN_PATTERN.test(token)) {
      throw new NotFoundException('Календарь не найден', tokenFile, ErrorCodes.CALENDAR_TOKEN_INVALID);
    }

    const user = await this.repository.findUserByCalendarToken(token);
    if (!user) {
      throw new NotFoundException('Календарь не найден', token, ErrorCodes.CALENDAR_TOKEN_INVALID);
    }

    const { events, tasks, projectDueDates = [] } = await this.repository.findFeedDataForUser(user.id);
    const vEvents: ICalendarVEvent[] = [
      ...events.map((event) => this.mapEventToVEvent(event)),
      ...tasks.map((task) => this.mapTaskToVEvent(task)),
      ...projectDueDates.map((project) => this.mapProjectDueToVEvent(project)),
    ];

    return this.exporter.build({
      calendarName: normalizeIcsSingleLine(`Хлопушка — ${user.name}`),
      method: 'PUBLISH',
      events: vEvents,
    });
  }

  private generateToken(): string {
    return randomBytes(TOKEN_BYTE_LENGTH).toString('hex');
  }

  private mapEventToVEvent(event: ICalendarFeedEvent): ICalendarVEvent {
    return {
      uid: `event-${event.id}@hlopushka`,
      summary: normalizeIcsSingleLine(`[${event.project.title}] ${event.title}`),
      description: event.description,
      location: event.location ? normalizeIcsSingleLine(event.location) : event.location,
      startAt: event.startAt,
      endAt: event.endAt,
      allDay: event.allDay,
      sequence: event.sequence,
      status: 'CONFIRMED',
    };
  }

  private mapTaskToVEvent(task: ICalendarFeedTask): ICalendarVEvent {
    const stageLabel = STAGE_LABELS[task.stage as Stage];
    const description = `Проект: ${task.project.title}\nЭтап: ${stageLabel}${
      task.description ? `\n\n${task.description}` : ''
    }`;

    return {
      uid: `task-${task.id}@hlopushka`,
      summary: normalizeIcsSingleLine(`[Дедлайн · ${task.project.title}] ${task.title}`),
      description,
      startAt: task.deadline,
      endAt: new Date(task.deadline.getTime() + TASK_DEADLINE_DURATION_MS),
      allDay: false,
      sequence: task.version,
      status: 'CONFIRMED',
    };
  }

  private mapProjectDueToVEvent(project: ICalendarFeedProjectDue): ICalendarVEvent {
    return {
      uid: `project-due-${project.id}@hlopushka`,
      summary: normalizeIcsSingleLine(`[Сдача проекта] ${project.title}`),
      description: `Дата сдачи проекта «${project.title}»`,
      startAt: project.dueDate,
      endAt: project.dueDate,
      allDay: true,
      sequence: 0,
      status: 'CONFIRMED',
    };
  }
}
