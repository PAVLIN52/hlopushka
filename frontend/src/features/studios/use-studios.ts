'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { CreateStudioDto, StudioDto, StudioSummaryDto, UpdateStudioDto } from '@hlopushka/shared';

import { studiosApi } from './api';

/** Ключ кеша списка студий пользователя. */
export const STUDIOS_KEY = ['studios'] as const;

/** Ключ кеша конкретной студии. */
export const studioKey = (studioId: string) => ['studios', studioId] as const;

/** Список студий, в которых состоит текущий пользователь (FR-007). */
export function useStudios() {
  return useQuery<StudioSummaryDto[]>({
    queryKey: STUDIOS_KEY,
    queryFn: studiosApi.list,
  });
}

/** Данные конкретной студии с ролью текущего пользователя. */
export function useStudio(studioId: string | undefined) {
  return useQuery<StudioDto>({
    queryKey: studioKey(studioId ?? ''),
    queryFn: () => studiosApi.get(studioId!),
    enabled: Boolean(studioId),
  });
}

/** Создание студии: создатель становится руководителем (FR-006). */
export function useCreateStudio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: CreateStudioDto) => studiosApi.create(dto),
    onSuccess: (studio) => {
      queryClient.setQueryData(studioKey(studio.id), studio);
      void queryClient.invalidateQueries({ queryKey: STUDIOS_KEY });
    },
  });
}

/** Переименование студии (только руководитель). */
export function useUpdateStudio(studioId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: UpdateStudioDto) => studiosApi.update(studioId, dto),
    onSuccess: (studio) => {
      queryClient.setQueryData(studioKey(studioId), studio);
      void queryClient.invalidateQueries({ queryKey: STUDIOS_KEY });
    },
  });
}
