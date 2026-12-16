/** DI-токен адаптера Telegram Bot API (`ITelegramClient`). */
export const TELEGRAM_CLIENT = Symbol('TELEGRAM_CLIENT');

/** Кнопка inline-клавиатуры Telegram. */
export interface ITelegramInlineButton {
  readonly text: string;
  readonly callback_data: string;
}

/** Inline-клавиатура Telegram (массив строк кнопок). */
export interface ITelegramInlineKeyboardMarkup {
  readonly inline_keyboard: ReadonlyArray<readonly ITelegramInlineButton[]>;
}

/** Пользователь Telegram из входящего апдейта. */
export interface ITelegramFromUser {
  readonly id: number;
  readonly is_bot?: boolean;
  readonly first_name?: string;
  readonly last_name?: string;
  readonly username?: string;
}

/** Чат Telegram из входящего апдейта. */
export interface ITelegramChat {
  readonly id: number;
  readonly type: 'private' | 'group' | 'supergroup' | 'channel';
  readonly title?: string;
  readonly username?: string;
  readonly first_name?: string;
  readonly last_name?: string;
}

/** Документ, видео, аудио или голосовое вложение Telegram. */
export interface ITelegramFileAttachment {
  readonly file_id: string;
  readonly file_name?: string;
  readonly mime_type?: string;
  readonly file_size?: number;
}

/** Фотография Telegram (размер из массива `photo`). */
export interface ITelegramPhotoSize {
  readonly file_id: string;
  readonly width: number;
  readonly height: number;
  readonly file_size?: number;
}

/** Входящее сообщение Telegram (упрощённый типизированный срез Bot API). */
export interface ITelegramMessage {
  readonly message_id: number;
  readonly date?: number;
  readonly from?: ITelegramFromUser;
  readonly chat: ITelegramChat;
  readonly text?: string;
  readonly caption?: string;
  readonly reply_to_message?: ITelegramMessage;
  readonly forward_from?: ITelegramFromUser;
  readonly forward_sender_name?: string;
  readonly document?: ITelegramFileAttachment;
  readonly video?: ITelegramFileAttachment;
  readonly audio?: ITelegramFileAttachment;
  readonly voice?: ITelegramFileAttachment;
  readonly photo?: readonly ITelegramPhotoSize[];
}

/** Нажатие inline-кнопки в Telegram. */
export interface ITelegramCallbackQuery {
  readonly id: string;
  readonly from: ITelegramFromUser;
  readonly message?: ITelegramMessage;
  readonly data?: string;
}

/** Входящий апдейт Telegram Bot API (Webhook или `getUpdates`). */
export interface ITelegramUpdate {
  readonly update_id: number;
  readonly message?: ITelegramMessage;
  readonly callback_query?: ITelegramCallbackQuery;
}

/** Описание прикреплённого файла Telegram, сохраняемое в буфере/черновике. */
export interface ITelegramStoredFileDescriptor {
  readonly fileId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly fileSize: number;
}

/** Опции скачивания файла из Telegram Bot API (ограничение размера и отмена). */
export interface ITelegramDownloadFileOptions {
  readonly maxBytes?: number;
  readonly signal?: AbortSignal;
}

/** Результат скачивания файла из Telegram Bot API (или Local Bot API Server). */
export interface IDownloadedTelegramFile {
  readonly buffer: Buffer;
  readonly sizeBytes: number;
}

/** Параметры отправки сообщения в Telegram. */
export interface ISendTelegramMessageInput {
  readonly chatId: string | bigint | number;
  readonly text: string;
  readonly replyToMessageId?: number;
  readonly replyMarkup?: ITelegramInlineKeyboardMarkup;
}

/** Параметры редактирования сообщения в Telegram. */
export interface IEditTelegramMessageInput {
  readonly chatId: string | bigint | number;
  readonly messageId: number;
  readonly text: string;
  readonly replyMarkup?: ITelegramInlineKeyboardMarkup;
}

/**
 * Контракт адаптера Telegram Bot API (паттерн Adapter, принцип V).
 *
 * Изолирует доменную логику бота от HTTP-вызовов Telegram и поддерживает
 * как облачный `api.telegram.org`, так и локальный Bot API Server до 2 ГБ.
 */
export interface ITelegramClient {
  /** `true`, если настроен реальный токен бота (`TELEGRAM_BOT_TOKEN`). */
  isConfigured(): boolean;
  /** Отправляет текстовое сообщение (опционально с inline-клавиатурой) и возвращает `message_id`. */
  sendMessage(input: ISendTelegramMessageInput): Promise<{ messageId: number }>;
  /** Редактирует ранее отправленное сообщение бота (текст и/или клавиатуру). */
  editMessageText(input: IEditTelegramMessageInput): Promise<void>;
  /** Отвечает на нажатие inline-кнопки, снимая спиннер в клиенте Telegram. */
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void>;
  /** Скачивает файл по `file_id` через `getFile` (облачный или Local Bot API Server). */
  downloadFile(
    fileId: string,
    options?: ITelegramDownloadFileOptions,
  ): Promise<IDownloadedTelegramFile>;
  /** Возвращает username бота через `getMe` (если не задан в `.env`). */
  getBotUsername(): Promise<string | null>;
  /** Получает новые апдейты через long polling (`getUpdates`). */
  getUpdates(offset?: number, timeoutSeconds?: number, signal?: AbortSignal): Promise<ITelegramUpdate[]>;
  /** Детерминированно освобождает внутренние ресурсы (принцип IV). */
  dispose(): void;
}
