import type {
  StudioTelegramStatusDto,
  TelegramLinkCodeDto,
  TelegramUserStatusDto,
  UpdateTelegramNotificationsDto,
} from '@hlopushka/shared';

import { api } from '@/lib/api-client';

/** Статус привязки личного Telegram-аккаунта текущего пользователя. */
export function getMyTelegramStatus(): Promise<TelegramUserStatusDto> {
  return api.get<TelegramUserStatusDto>('/telegram/me');
}

/** Создание одноразового кода привязки личного Telegram-аккаунта. */
export function createUserTelegramLinkCode(): Promise<TelegramLinkCodeDto> {
  return api.post<TelegramLinkCodeDto>('/telegram/me/link-code');
}

/** Включение или отключение личных уведомлений в Telegram. */
export function updateMyTelegramNotifications(enabled: boolean): Promise<TelegramUserStatusDto> {
  const body: UpdateTelegramNotificationsDto = { enabled };
  return api.patch<TelegramUserStatusDto>('/telegram/me/notifications', body);
}

/** Отвязка личного Telegram-аккаунта текущего пользователя. */
export function unlinkMyTelegram(): Promise<void> {
  return api.delete<void>('/telegram/me');
}

/** Статус интеграции Telegram и список привязанных чатов студии. */
export function getStudioTelegramStatus(studioId: string): Promise<StudioTelegramStatusDto> {
  return api.get<StudioTelegramStatusDto>(`/studios/${studioId}/telegram`);
}

/** Создание одноразового кода привязки группового Telegram-чата к студии. */
export function createStudioTelegramLinkCode(studioId: string): Promise<TelegramLinkCodeDto> {
  return api.post<TelegramLinkCodeDto>(`/studios/${studioId}/telegram/link-code`);
}

/** Отвязка группового Telegram-чата от студии. */
export function unlinkStudioTelegramChat(studioId: string, chatLinkId: string): Promise<void> {
  return api.delete<void>(`/studios/${studioId}/telegram/chats/${chatLinkId}`);
}
