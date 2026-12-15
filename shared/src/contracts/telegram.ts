/** Статус привязки личного Telegram-аккаунта текущего пользователя. */
export interface TelegramUserStatusDto {
  linked: boolean;
  telegramUsername: string | null;
  notificationsEnabled: boolean;
  botConfigured: boolean;
  botUsername: string | null;
}

/** Одноразовый код привязки личного аккаунта или группового чата студии. */
export interface TelegramLinkCodeDto {
  code: string;
  /** Готовая команда для отправки боту (`/start <код>` или `/link <код>`). */
  command: string;
  /** Ссылка `https://t.me/<bot>?start=<код>` (для личной привязки, если известен username бота). */
  deepLinkUrl: string | null;
  expiresAt: string;
}

/** Привязанный к студии групповой Telegram-чат. */
export interface TelegramChatLinkDto {
  id: string;
  studioId: string;
  chatId: string;
  title: string;
  linkedBy: { id: string; name: string };
  createdAt: string;
}

/** Сводный статус интеграций Telegram и ИИ-анализа (Gemini) на уровне студии. */
export interface StudioTelegramStatusDto {
  botConfigured: boolean;
  botUsername: string | null;
  aiProvider: 'gemini' | 'heuristic';
  aiModel: string;
  chats: TelegramChatLinkDto[];
}

/** Запрос на переключение Telegram-уведомлений в профиле пользователя. */
export interface UpdateTelegramNotificationsDto {
  enabled: boolean;
}
