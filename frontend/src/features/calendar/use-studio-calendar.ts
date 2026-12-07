'use client';

import { useQuery } from '@tanstack/react-query';

import type { StudioCalendarDto } from '@hlopushka/shared';

import { getStudioCalendar } from './api';

/** Ключ кеша сводного календаря студии. */
export const studioCalendarKey = (studioId: string, projectId?: string) =>
  ['studio-calendar', studioId, projectId ?? 'all'] as const;

/** Сводный календарь студии: смены и дедлайны задач доступных проектов. */
export function useStudioCalendar(
  studioId: string | undefined,
  params?: { from?: string; to?: string; projectId?: string },
) {
  return useQuery<StudioCalendarDto>({
    queryKey: [
      ...studioCalendarKey(studioId ?? '', params?.projectId),
      params?.from ?? null,
      params?.to ?? null,
    ],
    queryFn: () => getStudioCalendar(studioId!, params),
    enabled: Boolean(studioId),
  });
}
