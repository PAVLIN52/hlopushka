import { CustomException, ErrorCodes } from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';

import {
  IDownloadedTelegramFile,
  IEditTelegramMessageInput,
  ISendTelegramMessageInput,
  ITelegramClient,
  ITelegramDownloadFileOptions,
  ITelegramInlineKeyboardMarkup,
  ITelegramUpdate,
} from './telegram-client.interface';

const LOG_CONTEXT = 'Telegram';

/** Запись об отправленном сообщении в памяти `NoopTelegramClient`. */
export interface INoopTelegramSentMessage {
  readonly messageId: number;
  readonly chatId: string;
  readonly text: string;
  readonly replyToMessageId?: number;
  readonly replyMarkup?: ITelegramInlineKeyboardMarkup;
}

/** Запись об отредактированном сообщении в памяти `NoopTelegramClient`. */
export interface INoopTelegramEditedMessage {
  readonly chatId: string;
  readonly messageId: number;
  readonly text: string;
  readonly replyMarkup?: ITelegramInlineKeyboardMarkup;
}

/** Запись об ответе на callback query в памяти `NoopTelegramClient`. */
export interface INoopTelegramAnsweredCallback {
  readonly callbackQueryId: string;
  readonly text?: string;
}

/**
 * Заглушка адаптера Telegram Bot API для локальной разработки и тестов.
 *
 * Паттерн «Адаптер» (Adapter, принцип V): используется при отсутствии
 * `TELEGRAM_BOT_TOKEN`, сохраняет отправленные сообщения, редактирования и
 * callback-ответы в памяти и пишет краткие информационные сообщения в `AppLogger`.
 */
export class NoopTelegramClient implements ITelegramClient {
  private readonly logger = AppLogger.getInstance();

  private readonly sentMessageRecords: INoopTelegramSentMessage[] = [];

  private readonly editedMessageRecords: INoopTelegramEditedMessage[] = [];

  private readonly answeredCallbackRecords: INoopTelegramAnsweredCallback[] = [];

  private nextMessageId = 1;

  /** Список сообщений, записанных в текущем жизненном цикле заглушки. */
  public get sentMessages(): readonly INoopTelegramSentMessage[] {
    return this.sentMessageRecords;
  }

  /** Список редактирований сообщений, записанных в текущем жизненном цикле заглушки. */
  public get editedMessages(): readonly INoopTelegramEditedMessage[] {
    return this.editedMessageRecords;
  }

  /** Список ответов на inline-кнопки, записанных в текущем жизненном цикле заглушки. */
  public get answeredCallbacks(): readonly INoopTelegramAnsweredCallback[] {
    return this.answeredCallbackRecords;
  }

  /** Возвращает `false`, так как реальный токен бота не задан. */
  public isConfigured(): boolean {
    return false;
  }

  /** Сохраняет сообщение в памяти, логирует событие и возвращает синтетический `messageId`. */
  public async sendMessage(input: ISendTelegramMessageInput): Promise<{ messageId: number }> {
    const messageId = this.nextMessageId++;
    const chatId = String(input.chatId);

    this.sentMessageRecords.push({
      messageId,
      chatId,
      text: input.text,
      ...(input.replyToMessageId !== undefined ? { replyToMessageId: input.replyToMessageId } : {}),
      ...(input.replyMarkup !== undefined ? { replyMarkup: input.replyMarkup } : {}),
    });

    this.logger.log(
      `Telegram не настроен: записано сообщение #${messageId} для чата ${chatId}`,
      LOG_CONTEXT,
    );

    return { messageId };
  }

  /** Сохраняет редактирование сообщения в памяти и логирует событие. */
  public async editMessageText(input: IEditTelegramMessageInput): Promise<void> {
    const chatId = String(input.chatId);

    this.editedMessageRecords.push({
      chatId,
      messageId: input.messageId,
      text: input.text,
      ...(input.replyMarkup !== undefined ? { replyMarkup: input.replyMarkup } : {}),
    });

    this.logger.log(
      `Telegram не настроен: записано редактирование сообщения #${input.messageId} в чате ${chatId}`,
      LOG_CONTEXT,
    );
  }

  /** Сохраняет ответ на callback query в памяти и логирует событие. */
  public async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    this.answeredCallbackRecords.push({
      callbackQueryId,
      ...(text !== undefined ? { text } : {}),
    });

    this.logger.log(
      `Telegram не настроен: записан ответ на callback ${callbackQueryId}`,
      LOG_CONTEXT,
    );
  }

  /** Возвращает детерминированный буфер `telegram-file:<fileId>` для офлайн- и E2E-тестов. */
  public async downloadFile(
    fileId: string,
    options?: ITelegramDownloadFileOptions,
  ): Promise<IDownloadedTelegramFile> {
    const buffer = Buffer.from(`telegram-file:${fileId}`, 'utf8');
    if (options?.maxBytes !== undefined && buffer.length > options.maxBytes) {
      throw new CustomException(
        'Размер файла Telegram превышает допустимый лимит',
        buffer.length,
        ErrorCodes.FILE_TOO_LARGE,
      );
    }
    this.logger.log(
      `Telegram не настроен: возвращён тестовый буфер для файла ${fileId} (${buffer.length} Б)`,
      LOG_CONTEXT,
    );
    return { buffer, sizeBytes: buffer.length };
  }

  /** В режиме заглушки username бота неизвестен (`null`). */
  public async getBotUsername(): Promise<string | null> {
    return null;
  }

  /** В режиме заглушки новые апдейты не поступают. */
  public async getUpdates(
    _offset?: number,
    _timeoutSeconds?: number,
    _signal?: AbortSignal,
  ): Promise<ITelegramUpdate[]> {
    return [];
  }

  /** Очищает накопленные в памяти записи сообщений, редактирований и callback-ответов. */
  public clear(): void {
    this.sentMessageRecords.length = 0;
    this.editedMessageRecords.length = 0;
    this.answeredCallbackRecords.length = 0;
    this.nextMessageId = 1;
  }

  /** Детерминированно очищает внутреннее состояние заглушки (принцип IV). */
  public dispose(): void {
    this.clear();
  }
}
