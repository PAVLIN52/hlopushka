'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import type { StudioStorageStatusDto } from '@hlopushka/shared';

import { ApiRequestError } from '@/lib/api-client';

import { disconnectStudioStorage, getGoogleDriveAuthUrl, getStudioStorageStatus } from './api';

/** Ключ кеша статуса облачного хранилища студии. */
export const studioStorageKey = (studioId: string) => ['studio-storage', studioId] as const;

/** Статус подключения облачного хранилища студии. */
export function useStudioStorageStatus(studioId: string | undefined) {
  return useQuery<StudioStorageStatusDto>({
    queryKey: studioStorageKey(studioId ?? ''),
    queryFn: () => getStudioStorageStatus(studioId!),
    enabled: Boolean(studioId),
  });
}

/** Запуск OAuth2-авторизации Google Диска для студии. */
export function useConnectGoogleDrive(studioId: string) {
  return useMutation({
    mutationFn: () => getGoogleDriveAuthUrl(studioId),
    onSuccess: ({ authUrl }) => {
      window.location.assign(authUrl);
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError
          ? error.message
          : 'Не удалось начать подключение Google Диска',
      );
    },
  });
}

/** Отключение облачного хранилища студии. */
export function useDisconnectStudioStorage(studioId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => disconnectStudioStorage(studioId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studioStorageKey(studioId) });
      toast.success('Хранилище отключено');
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError ? error.message : 'Не удалось отключить хранилище',
      );
    },
  });
}
