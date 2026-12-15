'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import type {
  ConvertInboxItemToTaskDto,
  CreateInboxItemDto,
  InboxItemDto,
  InboxStatus,
  UpdateInboxItemDto,
} from '@hlopushka/shared';

import { boardKey } from '@/features/board/use-board';
import { ApiRequestError } from '@/lib/api-client';

import {
  convertInboxItemToTask,
  createInboxItem,
  deleteInboxItem,
  getProjectInbox,
  updateInboxItem,
} from './api';

/** Ключ кеша списка материалов в «Пачке» проекта с учётом фильтра по статусу. */
export const projectInboxKey = (projectId: string, status?: InboxStatus) =>
  ['project-inbox', projectId, status ?? 'ALL'] as const;

/** Список материалов «Пачки» проекта. */
export function useProjectInbox(projectId: string | undefined, status?: InboxStatus) {
  return useQuery<InboxItemDto[]>({
    queryKey: projectInboxKey(projectId ?? '', status),
    queryFn: () => getProjectInbox(projectId!, status),
    enabled: Boolean(projectId),
  });
}

/** Добавление материала в «Пачку» проекта. */
export function useCreateInboxItem(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: CreateInboxItemDto) => createInboxItem(projectId, dto),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-inbox', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['project-attachments', projectId] });
      toast.success('Материал добавлен');
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError ? error.message : 'Не удалось добавить материал',
      );
    },
  });
}

/** Обновление материала в «Пачке» проекта. */
export function useUpdateInboxItem(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, dto }: { itemId: string; dto: UpdateInboxItemDto }) =>
      updateInboxItem(projectId, itemId, dto),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-inbox', projectId] });
      toast.success('Материал обновлён');
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError ? error.message : 'Не удалось обновить материал',
      );
    },
  });
}

/** Удаление материала из «Пачки» проекта. */
export function useDeleteInboxItem(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (itemId: string) => deleteInboxItem(projectId, itemId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-inbox', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['project-attachments', projectId] });
      toast.success('Материал удалён');
    },
    onError: (error) => {
      toast.error(error instanceof ApiRequestError ? error.message : 'Не удалось удалить материал');
    },
  });
}

/** Конвертация материала «Пачки» в задачу на канбан-доске проекта. */
export function useConvertInboxItemToTask(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, dto }: { itemId: string; dto?: ConvertInboxItemToTaskDto }) =>
      convertInboxItemToTask(projectId, itemId, dto ?? {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-inbox', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['project-attachments', projectId] });
      void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
      toast.success('Задача создана на доске');
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError
          ? error.message
          : 'Не удалось создать задачу из материала',
      );
    },
  });
}
