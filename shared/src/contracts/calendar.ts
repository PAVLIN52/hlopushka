import type { Priority, RsvpStatus, Stage, TaskType } from '../enums';

import type { UserDto } from './auth';

/** Участник смены/события проекта с его RSVP-статусом. */
export interface EventParticipantDto {
  userId: string;
  name: string;
  email: string;
  rsvpStatus: RsvpStatus;
  respondedAt: string | null;
}

/** Съёмочная смена или календарное событие проекта. */
export interface ProjectEventDto {
  id: string;
  projectId: string;
  projectTitle: string;
  title: string;
  description: string | null;
  location: string | null;
  /** Начало события в ISO 8601 (UTC). */
  startAt: string;
  /** Окончание события в ISO 8601 (UTC). */
  endAt: string;
  allDay: boolean;
  createdBy: Pick<UserDto, 'id' | 'name'>;
  sequence: number;
  participants: EventParticipantDto[];
  createdAt: string;
  updatedAt: string;
}

/** Тело запроса на создание смены/события проекта. */
export interface CreateProjectEventDto {
  title: string;
  description?: string;
  location?: string;
  startAt: string;
  endAt: string;
  allDay?: boolean;
  participantIds?: string[];
}

/** Тело запроса на обновление смены/события проекта. */
export interface UpdateProjectEventDto {
  title?: string;
  description?: string | null;
  location?: string | null;
  startAt?: string;
  endAt?: string;
  allDay?: boolean;
  participantIds?: string[];
}

/** Тело запроса на обновление собственного RSVP-статуса участника события. */
export interface UpdateEventRsvpDto {
  rsvpStatus: RsvpStatus;
}

/** Дедлайн задачи для отображения в календаре проекта или студии. */
export interface CalendarTaskDeadlineDto {
  id: string;
  projectId: string;
  projectTitle: string;
  title: string;
  stage: Stage;
  type: TaskType;
  priority: Priority;
  deadline: string;
  isOverdue: boolean;
  assignee: Pick<UserDto, 'id' | 'name'> | null;
}

/** Дата сдачи проекта для отображения в календаре. */
export interface CalendarProjectDueDateDto {
  projectId: string;
  projectTitle: string;
  /** Дата сдачи в формате `YYYY-MM-DD`. */
  dueDate: string;
}

/** Сводный ответ календаря студии (доступные проекты, смены, дедлайны задач и даты сдачи проектов). */
export interface StudioCalendarDto {
  projects: Array<{ id: string; title: string; dueDate: string | null }>;
  events: ProjectEventDto[];
  deadlines: CalendarTaskDeadlineDto[];
  projectDueDates: CalendarProjectDueDateDto[];
}

/** Персональные ссылки подписки пользователя на `.ics`-фид. */
export interface CalendarSubscriptionDto {
  feedUrl: string;
  webcalUrl: string;
  googleCalendarUrl: string;
}
