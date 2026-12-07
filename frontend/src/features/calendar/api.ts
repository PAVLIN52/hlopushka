import type {
  CalendarSubscriptionDto,
  CreateProjectEventDto,
  ProjectEventDto,
  StudioCalendarDto,
  UpdateEventRsvpDto,
  UpdateProjectEventDto,
} from '@hlopushka/shared';

import { api, API_URL } from '@/lib/api-client';

/** Собирает query-строку из заданных (непустых) строковых параметров. */
function buildQuery(params?: Record<string, string | undefined>): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

/** Список смен и событий проекта за период. */
export function getProjectEvents(
  projectId: string,
  params?: { from?: string; to?: string },
): Promise<ProjectEventDto[]> {
  return api.get<ProjectEventDto[]>(`/projects/${projectId}/events${buildQuery(params)}`);
}

/** Создание смены/события проекта (только руководитель студии). */
export function createProjectEvent(
  projectId: string,
  dto: CreateProjectEventDto,
): Promise<ProjectEventDto> {
  return api.post<ProjectEventDto>(`/projects/${projectId}/events`, dto);
}

/** Обновление смены/события проекта (только руководитель студии). */
export function updateProjectEvent(
  projectId: string,
  eventId: string,
  dto: UpdateProjectEventDto,
): Promise<ProjectEventDto> {
  return api.patch<ProjectEventDto>(`/projects/${projectId}/events/${eventId}`, dto);
}

/** Удаление смены/события проекта (только руководитель студии). */
export function deleteProjectEvent(projectId: string, eventId: string): Promise<void> {
  return api.delete<void>(`/projects/${projectId}/events/${eventId}`);
}

/** Обновление собственного RSVP-статуса участника смены. */
export function updateEventRsvp(
  projectId: string,
  eventId: string,
  dto: UpdateEventRsvpDto,
): Promise<ProjectEventDto> {
  return api.patch<ProjectEventDto>(`/projects/${projectId}/events/${eventId}/rsvp`, dto);
}

/** Ссылка для прямого скачивания `.ics`-приглашения конкретного события проекта. */
export function getEventInviteUrl(projectId: string, eventId: string): string {
  return `${API_URL}/projects/${projectId}/events/${eventId}/invite.ics`;
}

/** Сводный календарь студии: доступные проекты, смены и дедлайны задач. */
export function getStudioCalendar(
  studioId: string,
  params?: { from?: string; to?: string; projectId?: string },
): Promise<StudioCalendarDto> {
  return api.get<StudioCalendarDto>(`/studios/${studioId}/calendar${buildQuery(params)}`);
}

/** Получение персональных ссылок подписки пользователя на `.ics`-фид. */
export function getCalendarSubscription(): Promise<CalendarSubscriptionDto> {
  return api.get<CalendarSubscriptionDto>('/calendar/subscription');
}

/** Перевыпуск персонального токена календарной подписки. */
export function rotateCalendarSubscription(): Promise<CalendarSubscriptionDto> {
  return api.post<CalendarSubscriptionDto>('/calendar/subscription/rotate');
}
