'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import type { StudioAiStatusDto, UpsertStudioAiKeyDto } from '@hlopushka/shared';

import { studioTelegramKey } from '@/features/telegram/use-telegram';
import { ApiRequestError } from '@/lib/api-client';

import { deleteStudioAiKey, getStudioAiStatus, saveStudioAiKey } from './api';

/** Ключ кеша статуса BYOK Gemini API для студии. */
export const studioAiKey = (studioId: string) => ['studio-ai', studioId] as const;

/** Статус подключения ИИ-анализа студии (`studio_key`, `server_fallback` или `heuristic`). */
export function useStudioAiStatus(studioId: string | undefined) {
  return useQuery<StudioAiStatusDto>({
    queryKey: studioAiKey(studioId ?? ''),
    queryFn: () => getStudioAiStatus(studioId!),
    enabled: Boolean(studioId),
  });
}

/** Проверка и сохранение собственного Gemini API-ключа студии. */
export function useSaveStudioAiKey(studioId: string) {
  const queryClient = useQueryClient();
  return useMutation<StudioAiStatusDto, Error, UpsertStudioAiKeyDto>({
    mutationFn: (dto) => saveStudioAiKey(studioId, dto),
    onSuccess: (updated) => {
      queryClient.setQueryData(studioAiKey(studioId), updated);
      void queryClient.invalidateQueries({ queryKey: studioTelegramKey(studioId) });
      toast.success('Ключ Gemini проверен и сохранён');
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError
          ? error.message
          : 'Не удалось проверить и сохранить ключ Gemini',
      );
    },
  });
}

/** Удаление собственного Gemini API-ключа студии. */
export function useDeleteStudioAiKey(studioId: string) {
  const queryClient = useQueryClient();
  return useMutation<void, Error, void>({
    mutationFn: () => deleteStudioAiKey(studioId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studioAiKey(studioId) });
      void queryClient.invalidateQueries({ queryKey: studioTelegramKey(studioId) });
      toast.success('Ключ Gemini отключён');
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError ? error.message : 'Не удалось отключить ключ Gemini',
      );
    },
  });
}
