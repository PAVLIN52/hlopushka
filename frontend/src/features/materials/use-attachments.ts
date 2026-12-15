'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import type { AttachmentDto, CreateExternalLinkAttachmentDto } from '@hlopushka/shared';

import { ApiRequestError } from '@/lib/api-client';

import {
  createExternalLinkAttachment,
  deleteProjectAttachment,
  deleteProjectFolderAttachments,
  getProjectAttachments,
  uploadProjectAttachment,
} from './api';

/** Параметры фильтрации вложений проекта. */
export interface ProjectAttachmentsFilter {
  taskId?: string;
  inboxItemId?: string;
}

/** Входные параметры мутации загрузки файла в облачное хранилище проекта. */
export interface UploadAttachmentInput {
  file: File;
  taskId?: string;
  inboxItemId?: string;
}

/** Ключ кеша списка вложений проекта с учётом фильтров по задаче и материалу. */
export const projectAttachmentsKey = (projectId: string, filter?: ProjectAttachmentsFilter) =>
  ['project-attachments', projectId, filter?.taskId ?? null, filter?.inboxItemId ?? null] as const;

/** Список вложений проекта (или конкретной задачи/материала). */
export function useProjectAttachments(
  projectId: string | undefined,
  filter?: ProjectAttachmentsFilter,
) {
  return useQuery<AttachmentDto[]>({
    queryKey: projectAttachmentsKey(projectId ?? '', filter),
    queryFn: () => getProjectAttachments(projectId!, filter),
    enabled: Boolean(projectId),
  });
}

/** Загрузка файла в облачное хранилище проекта. */
export function useUploadAttachment(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ file, taskId, inboxItemId }: UploadAttachmentInput) =>
      uploadProjectAttachment(projectId, file, { taskId, inboxItemId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-attachments', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['project-inbox', projectId] });
      toast.success('Файл загружен');
    },
    onError: (error) => {
      toast.error(error instanceof ApiRequestError ? error.message : 'Не удалось загрузить файл');
    },
  });
}

/** Прикрепление внешней ссылки к проекту, задаче или материалу. */
export function useCreateExternalLinkAttachment(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (dto: CreateExternalLinkAttachmentDto) =>
      createExternalLinkAttachment(projectId, dto),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-attachments', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['project-inbox', projectId] });
      toast.success('Ссылка добавлена');
    },
    onError: (error) => {
      toast.error(error instanceof ApiRequestError ? error.message : 'Не удалось добавить ссылку');
    },
  });
}

/** Удаление вложения проекта. */
export function useDeleteAttachment(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (attachmentId: string) => deleteProjectAttachment(projectId, attachmentId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-attachments', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['project-inbox', projectId] });
      toast.success('Вложение удалено');
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError ? error.message : 'Не удалось удалить вложение',
      );
    },
  });
}

/** Удаление загруженной папки целиком (и в «Хлопушке», и в облачном хранилище). */
export function useDeleteFolderAttachments(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (params: { folderName: string; taskId?: string; inboxItemId?: string }) =>
      deleteProjectFolderAttachments(projectId, params),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['project-attachments', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['project-inbox', projectId] });
      toast.success(`Папка «${variables.folderName}» удалена`);
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError ? error.message : 'Не удалось удалить папку',
      );
    },
  });
}
