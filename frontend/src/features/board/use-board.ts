'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { BoardDto, CreateTaskDto, UpdateTaskDto } from '@hlopushka/shared';

import { boardApi } from './api';

/** Ключ кеша канбан-доски проекта. */
export const boardKey = (projectId: string) => ['projects', projectId, 'board'] as const;

/** Канбан-доска проекта: колонки по этапам, список просроченных задач и состояние истории. */
export function useBoard(projectId: string | undefined) {
  return useQuery<BoardDto>({
    queryKey: boardKey(projectId ?? ''),
    queryFn: () => boardApi.getBoard(projectId!),
    enabled: Boolean(projectId),
  });
}

/** Создание задачи на доске проекта (только руководитель). */
export function useCreateTask(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: CreateTaskDto) => boardApi.createTask(projectId, dto),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
    },
  });
}

/** Обновление полей задачи (только руководитель). */
export function useUpdateTask(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, dto }: { taskId: string; dto: UpdateTaskDto }) =>
      boardApi.updateTask(projectId, taskId, dto),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
    },
  });
}

/** Удаление задачи с доски проекта (только руководитель). */
export function useDeleteTask(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (taskId: string) => boardApi.deleteTask(projectId, taskId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
    },
  });
}
