'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import type {
  CreateProjectEventDto,
  ProjectEventDto,
  RsvpStatus,
  UpdateEventRsvpDto,
  UpdateProjectEventDto,
} from '@hlopushka/shared';

import { ApiRequestError } from '@/lib/api-client';

import {
  createProjectEvent,
  deleteProjectEvent,
  getProjectEvents,
  updateEventRsvp,
  updateProjectEvent,
} from './api';

/** Ключ кеша списка смен и событий проекта. */
export const projectEventsKey = (projectId: string) => ['project-events', projectId] as const;

/** Входные параметры мутации обновления RSVP-статуса участника смены. */
export type UpdateEventRsvpInput =
  | { eventId: string; dto: UpdateEventRsvpDto }
  | { eventId: string; rsvpStatus: RsvpStatus };

/** Запрос смен и событий проекта за период. */
export function useProjectEvents(
  projectId: string | undefined,
  params?: { from?: string; to?: string },
) {
  return useQuery<ProjectEventDto[]>({
    queryKey: [...projectEventsKey(projectId ?? ''), params?.from ?? null, params?.to ?? null],
    queryFn: () => getProjectEvents(projectId!, params),
    enabled: Boolean(projectId),
  });
}

/** Создание смены/события проекта. */
export function useCreateProjectEvent(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: CreateProjectEventDto) => createProjectEvent(projectId, dto),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectEventsKey(projectId) });
      void queryClient.invalidateQueries({ queryKey: ['studio-calendar'] });
      toast.success('Смена создана');
    },
    onError: (error) => {
      toast.error(error instanceof ApiRequestError ? error.message : 'Не удалось создать смену');
    },
  });
}

/** Обновление смены/события проекта. */
export function useUpdateProjectEvent(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ eventId, dto }: { eventId: string; dto: UpdateProjectEventDto }) =>
      updateProjectEvent(projectId, eventId, dto),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectEventsKey(projectId) });
      void queryClient.invalidateQueries({ queryKey: ['studio-calendar'] });
      toast.success('Смена обновлена');
    },
    onError: (error) => {
      toast.error(error instanceof ApiRequestError ? error.message : 'Не удалось обновить смену');
    },
  });
}

/** Удаление смены/события проекта. */
export function useDeleteProjectEvent(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (eventId: string) => deleteProjectEvent(projectId, eventId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectEventsKey(projectId) });
      void queryClient.invalidateQueries({ queryKey: ['studio-calendar'] });
      toast.success('Смена удалена');
    },
    onError: (error) => {
      toast.error(error instanceof ApiRequestError ? error.message : 'Не удалось удалить смену');
    },
  });
}

/** Обновление собственного RSVP-статуса участника смены. */
export function useUpdateEventRsvp(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateEventRsvpInput) =>
      updateEventRsvp(
        projectId,
        input.eventId,
        'dto' in input ? input.dto : { rsvpStatus: input.rsvpStatus },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectEventsKey(projectId) });
      void queryClient.invalidateQueries({ queryKey: ['studio-calendar'] });
      toast.success('Ответ обновлён');
    },
    onError: (error) => {
      toast.error(error instanceof ApiRequestError ? error.message : 'Не удалось обновить ответ');
    },
  });
}
