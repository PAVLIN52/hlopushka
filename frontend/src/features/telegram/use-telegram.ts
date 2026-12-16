'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import type { StudioTelegramStatusDto, TelegramUserStatusDto } from '@hlopushka/shared';

import { ApiRequestError } from '@/lib/api-client';

import {
  createStudioTelegramLinkCode,
  createUserTelegramLinkCode,
  getMyTelegramStatus,
  getStudioTelegramStatus,
  unlinkMyTelegram,
  unlinkStudioTelegramChat,
  updateMyTelegramNotifications,
} from './api';

/** Ключ кеша статуса личной привязки Telegram текущего пользователя. */
export const MY_TELEGRAM_KEY = ['telegram-me'] as const;

/** Ключ кеша статуса интеграции Telegram и чатов студии. */
export const studioTelegramKey = (studioId: string) => ['studio-telegram', studioId] as const;

/** Статус привязки личного Telegram-аккаунта текущего пользователя. */
export function useMyTelegramStatus() {
  return useQuery<TelegramUserStatusDto>({
    queryKey: MY_TELEGRAM_KEY,
    queryFn: getMyTelegramStatus,
  });
}

/** Выпуск одноразового кода привязки личного Telegram-аккаунта. */
export function useCreateUserTelegramLinkCode() {
  return useMutation({
    mutationFn: createUserTelegramLinkCode,
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError
          ? error.message
          : 'Не удалось создать код привязки Telegram',
      );
    },
  });
}

/** Переключение личных уведомлений в Telegram. */
export function useUpdateTelegramNotifications() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => updateMyTelegramNotifications(enabled),
    onSuccess: (status) => {
      void queryClient.invalidateQueries({ queryKey: MY_TELEGRAM_KEY });
      toast.success(
        status.notificationsEnabled
          ? 'Уведомления в Telegram включены'
          : 'Уведомления в Telegram отключены',
      );
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError
          ? error.message
          : 'Не удалось обновить настройки уведомлений в Telegram',
      );
    },
  });
}

/** Отвязка личного Telegram-аккаунта текущего пользователя. */
export function useUnlinkMyTelegram() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: unlinkMyTelegram,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: MY_TELEGRAM_KEY });
      toast.success('Telegram отвязан');
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError ? error.message : 'Не удалось отвязать Telegram',
      );
    },
  });
}

/** Статус интеграции Telegram и привязанных чатов студии. */
export function useStudioTelegramStatus(studioId: string | undefined) {
  return useQuery<StudioTelegramStatusDto>({
    queryKey: studioTelegramKey(studioId ?? ''),
    queryFn: () => getStudioTelegramStatus(studioId!),
    enabled: Boolean(studioId),
  });
}

/** Выпуск одноразового кода привязки группового чата к студии. */
export function useCreateStudioTelegramLinkCode(studioId: string) {
  return useMutation({
    mutationFn: () => createStudioTelegramLinkCode(studioId),
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError
          ? error.message
          : 'Не удалось создать код привязки чата',
      );
    },
  });
}

/** Отвязка группового Telegram-чата от студии. */
export function useUnlinkStudioTelegramChat(studioId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (chatLinkId: string) => unlinkStudioTelegramChat(studioId, chatLinkId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studioTelegramKey(studioId) });
      toast.success('Чат отвязан от студии');
    },
    onError: (error) => {
      toast.error(
        error instanceof ApiRequestError ? error.message : 'Не удалось отвязать чат от студии',
      );
    },
  });
}
