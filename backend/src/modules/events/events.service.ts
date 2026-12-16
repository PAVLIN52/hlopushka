import { Inject, Injectable } from '@nestjs/common';

import {
  CalendarProjectDueDateDto,
  CalendarTaskDeadlineDto,
  ProjectEventDto,
  RsvpStatus,
  Stage,
  StudioCalendarDto,
  StudioRole,
} from '@hlopushka/shared';

import {
  AccessDeniedException,
  ErrorCodes,
  NotFoundException,
  ValidationException,
} from '@/core/exceptions';
import { CalendarEventIterator } from '@/core/iterators';
import { AppLogger } from '@/core/patterns/singleton';
import {
  CalendarExporter,
  ICalendarAttendee,
  IcsInviteExportStrategy,
  normalizeIcsSingleLine,
} from '@/core/patterns/strategy';

import {
  CALENDAR_INVITE_SENDER,
  CalendarInviteMethod,
  ICalendarInviteSender,
} from '@/infrastructure/mail';

import { ProjectsService } from '@/modules/projects/projects.service';

import { CreateEventDto } from './dto/create-event.dto';
import { EventsQueryDto, StudioCalendarQueryDto } from './dto/events-query.dto';
import { UpdateEventDto } from './dto/update-event.dto';
import {
  DateRangeFilter,
  ProjectEventParticipantRecord,
  ProjectEventRecord,
} from './entities/project-event.entity';
import { EventsRepository } from './events.repository';

const LOG_CONTEXT = 'EventsService';

/** Максимальное время ожидания отправки SMTP-приглашения в HTTP-обработчике. */
export const INVITE_SEND_TIMEOUT_MS = 10_000;

function toIcsPartstat(status: RsvpStatus): ICalendarAttendee['partstat'] {
  if (status === RsvpStatus.ACCEPTED) return 'ACCEPTED';
  if (status === RsvpStatus.DECLINED) return 'DECLINED';
  return 'NEEDS-ACTION';
}

/**
 * Бизнес-логика календарных событий проекта, RSVP-ответов, рассылки `.ics`-приглашений
 * и сводного календаря студии.
 */
@Injectable()
export class EventsService {
  private readonly exporter = new CalendarExporter(new IcsInviteExportStrategy());
  private readonly logger = AppLogger.getInstance();

  constructor(
    private readonly events: EventsRepository,
    private readonly projects: ProjectsService,
    @Inject(CALENDAR_INVITE_SENDER)
    private readonly inviteSender: ICalendarInviteSender,
  ) {}

  /** Возвращает события проекта в хронологическом порядке (через `CalendarEventIterator`). */
  public async listByProject(projectId: string, query?: EventsQueryDto): Promise<ProjectEventDto[]> {
    const range = this.parseDateRange(query);
    const records = await this.events.findByProject(projectId, range);
    return Array.from(new CalendarEventIterator(records), (event) => event.toDto());
  }

  /**
   * Создаёт новое событие проекта, валидирует временной интервал и членство участников,
   * а при наличии участников отправляет им приглашение `METHOD:REQUEST`.
   */
  public async create(
    projectId: string,
    creatorId: string,
    dto: CreateEventDto,
  ): Promise<ProjectEventDto> {
    const startAt = this.parseIsoDate(dto.startAt, 'startAt');
    const endAt = this.parseIsoDate(dto.endAt, 'endAt');
    const allDay = dto.allDay ?? false;
    this.assertValidInterval(startAt, endAt, allDay);

    const participantIds = this.deduplicateIds(dto.participantIds ?? []);
    await this.assertParticipantsBelongToProject(projectId, participantIds);

    const created = await this.events.create({
      projectId,
      title: dto.title.trim(),
      description: dto.description ? dto.description : null,
      location: dto.location?.trim() ? dto.location.trim() : null,
      startAt,
      endAt,
      allDay,
      createdById: creatorId,
      participantIds,
    });

    if (created.participants.length > 0) {
      await this.sendInviteSafe(created, 'REQUEST', created.participants, created.sequence);
    }

    return created.toDto();
  }

  /**
   * Обновляет событие проекта: увеличивает `sequence` при изменении значимых полей,
   * сохраняет RSVP-статусы оставшихся участников, рассылает `REQUEST` и `CANCEL`.
   */
  public async update(
    projectId: string,
    eventId: string,
    dto: UpdateEventDto,
  ): Promise<ProjectEventDto> {
    const existing = await this.requireEventInProject(projectId, eventId);

    const nextTitle = dto.title !== undefined ? dto.title.trim() : existing.title;
    const nextDescription =
      dto.description !== undefined ? (dto.description ? dto.description : null) : existing.description;
    const nextLocation =
      dto.location !== undefined ? (dto.location?.trim() ? dto.location.trim() : null) : existing.location;
    const nextStartAt =
      dto.startAt !== undefined ? this.parseIsoDate(dto.startAt, 'startAt') : existing.startAt;
    const nextEndAt = dto.endAt !== undefined ? this.parseIsoDate(dto.endAt, 'endAt') : existing.endAt;
    const nextAllDay = dto.allDay !== undefined ? dto.allDay : existing.allDay;

    this.assertValidInterval(nextStartAt, nextEndAt, nextAllDay);

    let participantIds: string[] | undefined;
    if (dto.participantIds !== undefined) {
      participantIds = this.deduplicateIds(dto.participantIds);
      await this.assertParticipantsBelongToProject(projectId, participantIds);
    }

    const significantChanged =
      nextTitle !== existing.title ||
      nextDescription !== existing.description ||
      nextLocation !== existing.location ||
      nextStartAt.getTime() !== existing.startAt.getTime() ||
      nextEndAt.getTime() !== existing.endAt.getTime() ||
      nextAllDay !== existing.allDay;

    const existingParticipantIds = new Set(existing.participants.map((p) => p.userId.toLowerCase()));
    const nextParticipantIds = participantIds ? new Set(participantIds) : existingParticipantIds;

    const removedParticipants =
      participantIds !== undefined
        ? existing.participants.filter((p) => !nextParticipantIds.has(p.userId.toLowerCase()))
        : [];
    const addedUserIds =
      participantIds !== undefined
        ? new Set(participantIds.filter((userId) => !existingParticipantIds.has(userId)))
        : new Set<string>();

    const updated = await this.events.update(existing.id, {
      ...(dto.title !== undefined ? { title: nextTitle } : {}),
      ...(dto.description !== undefined ? { description: nextDescription } : {}),
      ...(dto.location !== undefined ? { location: nextLocation } : {}),
      ...(dto.startAt !== undefined ? { startAt: nextStartAt } : {}),
      ...(dto.endAt !== undefined ? { endAt: nextEndAt } : {}),
      ...(dto.allDay !== undefined ? { allDay: nextAllDay } : {}),
      ...(participantIds !== undefined ? { participantIds } : {}),
      bumpSequence: significantChanged,
    });

    if (removedParticipants.length > 0) {
      await this.sendInviteSafe(updated, 'CANCEL', removedParticipants, updated.sequence + 1);
    }

    if (significantChanged) {
      if (updated.participants.length > 0) {
        await this.sendInviteSafe(updated, 'REQUEST', updated.participants, updated.sequence);
      }
    } else if (addedUserIds.size > 0) {
      const addedParticipants = updated.participants.filter((p) =>
        addedUserIds.has(p.userId.toLowerCase()),
      );
      if (addedParticipants.length > 0) {
        await this.sendInviteSafe(updated, 'REQUEST', addedParticipants, updated.sequence);
      }
    }

    return updated.toDto();
  }

  /** Удаляет событие проекта и рассылает `METHOD:CANCEL` с `sequence + 1` всем его участникам. */
  public async delete(projectId: string, eventId: string): Promise<void> {
    const existing = await this.requireEventInProject(projectId, eventId);
    await this.events.delete(existing.id);

    if (existing.participants.length > 0) {
      await this.sendInviteSafe(existing, 'CANCEL', existing.participants, existing.sequence + 1);
    }
  }

  /**
   * Обновляет RSVP-статус текущего пользователя в событии проекта.
   *
   * @throws NotFoundException `EVENT_NOT_FOUND` — событие не найдено в проекте
   * @throws AccessDeniedException `ROLE_FORBIDDEN` — пользователь не указан участником события
   */
  public async updateRsvp(
    projectId: string,
    eventId: string,
    userId: string,
    rsvpStatus: RsvpStatus,
  ): Promise<ProjectEventDto> {
    const existing = await this.requireEventInProject(projectId, eventId);
    const normalizedUserId = userId.toLowerCase();
    const isParticipant = existing.participants.some(
      (participant) => participant.userId.toLowerCase() === normalizedUserId,
    );
    if (!isParticipant) {
      throw new AccessDeniedException(
        'Вы не указаны участником этого события',
        userId,
        ErrorCodes.ROLE_FORBIDDEN,
      );
    }

    const updated = await this.events.updateParticipantRsvp(existing.id, userId, rsvpStatus);
    return updated.toDto();
  }

  /** Формирует RFC 5545 `.ics`-приглашение (`METHOD:REQUEST`) для скачивания события. */
  public async buildEventInviteIcs(projectId: string, eventId: string): Promise<string> {
    const event = await this.requireEventInProject(projectId, eventId);
    return this.buildInviteIcs(event, 'REQUEST', event.participants, event.sequence);
  }

  /**
   * Возвращает сводный календарь студии: доступные проекты, отсортированные события
   * (`CalendarEventIterator`) и дедлайны задач с признаком просрочки.
   */
  public async getStudioCalendar(
    studioId: string,
    userId: string,
    role: StudioRole,
    query?: StudioCalendarQueryDto,
  ): Promise<StudioCalendarDto> {
    const isHead = role === StudioRole.HEAD;
    const accessibleProjects = await this.events.findAccessibleStudioProjects(studioId, userId, isHead);

    let targetProjectIds = accessibleProjects.map((project) => project.id);
    if (query?.projectId) {
      const normalizedProjectId = query.projectId.toLowerCase();
      const matched = accessibleProjects.find(
        (project) => project.id.toLowerCase() === normalizedProjectId,
      );
      if (!matched) {
        await this.projects.getById(query.projectId);
        throw new AccessDeniedException(
          'У вас нет доступа к этому проекту',
          query.projectId,
          ErrorCodes.PROJECT_ACCESS_DENIED,
        );
      }
      targetProjectIds = [matched.id];
    }

    const range = this.parseDateRange(query);
    const [eventRecords, taskDeadlines] = await Promise.all([
      this.events.findByProjects(targetProjectIds, range),
      this.events.findTaskDeadlinesByProjects(targetProjectIds, range),
    ]);

    const sortedEvents = Array.from(new CalendarEventIterator(eventRecords), (event) => event.toDto());
    const nowMs = Date.now();
    const deadlines: CalendarTaskDeadlineDto[] = taskDeadlines.map((task) => ({
      id: task.id,
      projectId: task.projectId,
      projectTitle: task.projectTitle,
      title: task.title,
      stage: task.stage,
      type: task.type,
      priority: task.priority,
      deadline: task.deadline.toISOString(),
      isOverdue: task.deadline.getTime() < nowMs && task.stage !== Stage.DONE,
      assignee: task.assignee,
    }));

    const targetSet = new Set(targetProjectIds);
    const projectDueDates: CalendarProjectDueDateDto[] = accessibleProjects
      .filter((project): project is typeof project & { dueDate: Date } => {
        if (!targetSet.has(project.id) || !project.dueDate) return false;
        if (range?.from && project.dueDate.getTime() < range.from.getTime()) return false;
        if (range?.to && project.dueDate.getTime() > range.to.getTime()) return false;
        return true;
      })
      .map((project) => ({
        projectId: project.id,
        projectTitle: project.title,
        dueDate: project.dueDate.toISOString().slice(0, 10),
      }));

    return {
      projects: accessibleProjects.map((project) => ({
        id: project.id,
        title: project.title,
        dueDate: project.dueDate ? project.dueDate.toISOString().slice(0, 10) : null,
      })),
      events: sortedEvents,
      deadlines,
      projectDueDates,
    };
  }

  private async requireEventInProject(projectId: string, eventId: string): Promise<ProjectEventRecord> {
    const event = await this.events.findByIdInProject(projectId, eventId);
    if (!event) {
      throw new NotFoundException('Событие не найдено', eventId, ErrorCodes.EVENT_NOT_FOUND);
    }
    return event;
  }

  private parseIsoDate(value: string, field: string): Date {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new ValidationException(
        'Некорректный формат даты события',
        { field, value },
        ErrorCodes.EVENT_TIME_INVALID,
      );
    }
    return parsed;
  }

  private parseDateRange(query?: EventsQueryDto): DateRangeFilter | undefined {
    if (!query?.from && !query?.to) return undefined;

    const from = query.from ? this.parseIsoDate(query.from, 'from') : undefined;
    const to = query.to ? this.parseIsoDate(query.to, 'to') : undefined;
    if (from && to && to.getTime() < from.getTime()) {
      throw new ValidationException(
        'Конец временного диапазона не может быть раньше начала',
        { from: query.from, to: query.to },
        ErrorCodes.EVENT_TIME_INVALID,
      );
    }
    return { from, to };
  }

  private assertValidInterval(startAt: Date, endAt: Date, allDay: boolean): void {
    const isValid = allDay
      ? endAt.getTime() >= startAt.getTime()
      : endAt.getTime() > startAt.getTime();
    if (!isValid) {
      throw new ValidationException(
        allDay
          ? 'Дата окончания события должна быть не раньше даты начала'
          : 'Время окончания события должно быть позже времени начала',
        { startAt: startAt.toISOString(), endAt: endAt.toISOString(), allDay },
        ErrorCodes.EVENT_TIME_INVALID,
      );
    }
  }

  private deduplicateIds(ids: readonly string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const id of ids) {
      const normalized = id.toLowerCase();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        result.push(normalized);
      }
    }
    return result;
  }

  private async assertParticipantsBelongToProject(
    projectId: string,
    participantIds: readonly string[],
  ): Promise<void> {
    if (participantIds.length === 0) return;

    const members = await this.projects.listMembers(projectId);
    const memberIds = new Set(members.map((item) => item.member.userId.toLowerCase()));

    for (const userId of participantIds) {
      if (!memberIds.has(userId)) {
        throw new ValidationException(
          'Участником события может быть только участник проекта',
          { userId },
          ErrorCodes.VALIDATION,
        );
      }
    }
  }

  private buildInviteIcs(
    event: ProjectEventRecord,
    method: CalendarInviteMethod,
    attendees: readonly ProjectEventParticipantRecord[],
    sequence: number,
  ): string {
    return this.exporter.build({
      calendarName: normalizeIcsSingleLine(`Хлопушка — ${event.projectTitle}`),
      method,
      events: [
        {
          uid: `event-${event.id}@hlopushka`,
          summary: normalizeIcsSingleLine(event.title),
          description: event.description,
          location: event.location ? normalizeIcsSingleLine(event.location) : event.location,
          startAt: event.startAt,
          endAt: event.endAt,
          allDay: event.allDay,
          sequence,
          dtstamp: new Date(),
          organizer: {
            name: normalizeIcsSingleLine(event.createdBy.name),
            email: event.createdBy.email,
          },
          attendees: attendees.map((participant) => ({
            name: normalizeIcsSingleLine(participant.name),
            email: participant.email,
            partstat: toIcsPartstat(participant.rsvpStatus),
          })),
        },
      ],
    });
  }

  private async sendInviteSafe(
    event: ProjectEventRecord,
    method: CalendarInviteMethod,
    recipients: readonly ProjectEventParticipantRecord[],
    sequence: number,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const attendeesForIcs = method === 'CANCEL' ? recipients : event.participants;
      const icsContent = this.buildInviteIcs(event, method, attendeesForIcs, sequence);
      const subject = normalizeIcsSingleLine(
        method === 'CANCEL'
          ? `Отмена: ${event.title} (${event.projectTitle})`
          : `Приглашение: ${event.title} (${event.projectTitle})`,
      );
      const text = this.buildInviteEmailText(event, method);

      const sendPromise = this.inviteSender.sendInvite({
        to: recipients.map((participant) => ({
          name: normalizeIcsSingleLine(participant.name),
          email: participant.email,
        })),
        subject,
        text,
        method,
        icsContent,
      });

      let timedOut = false;
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          reject(new Error(`Превышен таймаут отправки приглашения (${INVITE_SEND_TIMEOUT_MS} мс)`));
        }, INVITE_SEND_TIMEOUT_MS);
        timeoutId.unref();
      });

      // Исключаем UnhandledPromiseRejection, если медленный SMTP завершится с ошибкой после таймаута.
      sendPromise.catch((lateErr: unknown) => {
        if (timedOut) {
          const reason = lateErr instanceof Error ? lateErr.message : String(lateErr);
          this.logger.error(
            `Отложенная ошибка отправки приглашения (${method}) для события ${event.id}: ${reason}`,
            LOG_CONTEXT,
          );
        }
      });

      try {
        await Promise.race([sendPromise, timeoutPromise]);
      } finally {
        if (timeoutId !== null) {
          clearTimeout(timeoutId);
        }
      }
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Не удалось отправить календарное приглашение (${method}) для события ${event.id}: ${reason}`,
        LOG_CONTEXT,
      );
    }
  }

  private buildInviteEmailText(event: ProjectEventRecord, method: CalendarInviteMethod): string {
    const lines: string[] = [
      method === 'CANCEL'
        ? `Событие «${event.title}» в проекте «${event.projectTitle}» отменено (или вы сняты с участия).`
        : `Вас пригласили на событие «${event.title}» в проекте «${event.projectTitle}».`,
      `Начало: ${event.startAt.toISOString()}`,
      `Окончание: ${event.endAt.toISOString()}`,
    ];
    if (event.location) lines.push(`Локация: ${event.location}`);
    if (event.description) lines.push(`Описание: ${event.description}`);
    return lines.join('\n');
  }
}
