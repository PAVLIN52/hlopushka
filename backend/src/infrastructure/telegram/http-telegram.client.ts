import { readFile } from 'node:fs/promises';

import { CustomException, ErrorCodes } from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';

import { ITelegramConfig } from '@/config/app.config';

import {
  IDownloadedTelegramFile,
  IEditTelegramMessageInput,
  ISendTelegramMessageInput,
  ITelegramClient,
  ITelegramUpdate,
} from './telegram-client.interface';

const LOG_CONTEXT = 'Telegram';
const DEFAULT_POLL_TIMEOUT_SECONDS = 20;
const ALLOWED_UPDATES: readonly string[] = ['message', 'callback_query'];
const MESSAGE_NOT_MODIFIED_MARKER = 'message is not modified';
const REDACTED_TOKEN = '[REDACTED]';

interface ITelegramApiEnvelope<T> {
  readonly ok: boolean;
  readonly result?: T;
  readonly description?: string;
  readonly error_code?: number;
}

interface ITelegramSendMessageResult {
  readonly message_id: number;
}

interface ITelegramGetMeResult {
  readonly id: number;
  readonly username?: string;
}

interface ITelegramGetFileResult {
  readonly file_id: string;
  readonly file_path?: string;
  readonly file_size?: number;
}

interface ITelegramRawResponse<T> {
  readonly httpOk: boolean;
  readonly status: number;
  readonly envelope: ITelegramApiEnvelope<T> | null;
}

/**
 * HTTP-адаптер Telegram Bot API (паттерн «Адаптер», принцип V конституции).
 *
 * Работает как со стандартным облачным `https://api.telegram.org`, так и с
 * локальным Bot API Server (поддержка файлов до 2 ГБ через `TELEGRAM_API_BASE_URL`
 * и прямое чтение с общего тома при абсолютном `file_path`). Токен бота никогда
 * не попадает в сообщения исключений и записи журнала `AppLogger`.
 */
export class HttpTelegramClient implements ITelegramClient {
  private readonly logger = AppLogger.getInstance();

  private readonly apiBaseUrl: string;

  private cachedUsername: string | null = null;

  private usernameResolved = false;

  /**
   * @param telegramConfig проверенная конфигурация Telegram-бота из `AppConfig`
   */
  constructor(private readonly telegramConfig: ITelegramConfig) {
    this.apiBaseUrl = telegramConfig.apiBaseUrl.replace(/\/+$/, '');
  }

  /** Возвращает `true`, так как клиент настроен реальным токеном бота. */
  public isConfigured(): boolean {
    return true;
  }

  /** Отправляет текстовое сообщение (опционально с reply и inline-клавиатурой). */
  public async sendMessage(input: ISendTelegramMessageInput): Promise<{ messageId: number }> {
    const payload: Record<string, unknown> = {
      chat_id: String(input.chatId),
      text: input.text,
      ...(input.replyToMessageId !== undefined
        ? { reply_to_message_id: input.replyToMessageId }
        : {}),
      ...(input.replyMarkup !== undefined ? { reply_markup: input.replyMarkup } : {}),
    };

    const result = await this.callApi<ITelegramSendMessageResult>('sendMessage', payload);
    return { messageId: result.message_id };
  }

  /**
   * Редактирует ранее отправленное сообщение бота.
   *
   * Ошибку Telegram `message is not modified` обрабатывает безопасно как no-op.
   */
  public async editMessageText(input: IEditTelegramMessageInput): Promise<void> {
    const payload: Record<string, unknown> = {
      chat_id: String(input.chatId),
      message_id: input.messageId,
      text: input.text,
      ...(input.replyMarkup !== undefined ? { reply_markup: input.replyMarkup } : {}),
    };

    const raw = await this.requestApi<unknown>('editMessageText', payload);
    if (raw.httpOk && raw.envelope?.ok) {
      return;
    }

    const description = raw.envelope?.description ?? '';
    if (description.toLowerCase().includes(MESSAGE_NOT_MODIFIED_MARKER)) {
      this.logger.debug('editMessageText пропущен: сообщение не изменилось', LOG_CONTEXT);
      return;
    }

    this.throwApiError('editMessageText', raw.status, raw.envelope?.description);
  }

  /** Подтверждает нажатие inline-кнопки в Telegram. */
  public async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    const payload: Record<string, unknown> = {
      callback_query_id: callbackQueryId,
      ...(text !== undefined ? { text } : {}),
    };

    await this.callApi<boolean>('answerCallbackQuery', payload);
  }

  /**
   * Скачивает файл по `file_id` через `getFile`.
   *
   * При работе с Local Bot API Server и общим томом сначала пытается прочитать
   * абсолютный локальный путь напрямую с диска (файлы до 2 ГБ), а при его
   * отсутствии скачивает файл по HTTP с `apiBaseUrl`.
   */
  public async downloadFile(fileId: string): Promise<IDownloadedTelegramFile> {
    const fileInfo = await this.callApi<ITelegramGetFileResult>('getFile', { file_id: fileId });
    const filePath = fileInfo.file_path?.trim();
    if (!filePath) {
      this.logger.error('Telegram Bot API getFile не вернул file_path', LOG_CONTEXT);
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    if (filePath.startsWith('/')) {
      try {
        const localBuffer = await readFile(filePath);
        return { buffer: localBuffer, sizeBytes: localBuffer.length };
      } catch {
        // Локальный файл недоступен в текущем окружении — выполняем HTTP-скачивание.
      }
    }

    const normalizedPath = filePath.replace(/^\/+/, '');
    const downloadUrl = `${this.apiBaseUrl}/file/bot${this.telegramConfig.botToken}/${normalizedPath}`;

    let response: Response;
    try {
      response = await fetch(downloadUrl, { method: 'GET' });
    } catch (error: unknown) {
      const safeReason = this.sanitize(error instanceof Error ? error.message : 'Сетевая ошибка');
      this.logger.error(`Сбой сети при скачивании файла Telegram: ${safeReason}`, LOG_CONTEXT);
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    if (!response.ok) {
      this.logger.error(
        `Ошибка скачивания файла Telegram: HTTP ${response.status}`,
        LOG_CONTEXT,
      );
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    try {
      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      return { buffer, sizeBytes: buffer.length };
    } catch (error: unknown) {
      const safeReason = this.sanitize(error instanceof Error ? error.message : 'Ошибка чтения потока');
      this.logger.error(`Ошибка чтения тела файла Telegram: ${safeReason}`, LOG_CONTEXT);
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }
  }

  /** Возвращает закэшированный username бота или запрашивает его через `getMe`. */
  public async getBotUsername(): Promise<string | null> {
    if (this.usernameResolved) {
      return this.cachedUsername;
    }

    if (this.telegramConfig.botUsername) {
      this.cachedUsername = this.telegramConfig.botUsername;
      this.usernameResolved = true;
      return this.cachedUsername;
    }

    const me = await this.callApi<ITelegramGetMeResult>('getMe');
    this.cachedUsername = me.username ?? null;
    this.usernameResolved = true;
    return this.cachedUsername;
  }

  /** Запрашивает новые апдейты в режиме long polling (`getUpdates`). */
  public async getUpdates(
    offset?: number,
    timeoutSeconds?: number,
    signal?: AbortSignal,
  ): Promise<ITelegramUpdate[]> {
    const payload: Record<string, unknown> = {
      ...(offset !== undefined ? { offset } : {}),
      timeout: timeoutSeconds ?? DEFAULT_POLL_TIMEOUT_SECONDS,
      allowed_updates: ALLOWED_UPDATES,
    };

    const updates = await this.callApi<ITelegramUpdate[]>('getUpdates', payload, signal);
    return Array.isArray(updates) ? updates : [];
  }

  /** Выполняет POST-запрос к методу Telegram Bot API и проверяет статус ответа. */
  private async callApi<T>(
    method: string,
    payload?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    const raw = await this.requestApi<T>(method, payload, signal);
    if (!raw.httpOk || !raw.envelope || !raw.envelope.ok) {
      this.throwApiError(method, raw.status, raw.envelope?.description);
    }

    return raw.envelope.result as T;
  }

  /** Выполняет низкоуровневый JSON-запрос к Telegram Bot API без раскрытия токена в логах. */
  private async requestApi<T>(
    method: string,
    payload?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ITelegramRawResponse<T>> {
    const url = `${this.apiBaseUrl}/bot${this.telegramConfig.botToken}/${method}`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
        ...(signal ? { signal } : {}),
      });
    } catch (error: unknown) {
      const safeReason = this.sanitize(error instanceof Error ? error.message : 'Сетевая ошибка');
      this.logger.error(`Сбой сети при вызове Telegram API ${method}: ${safeReason}`, LOG_CONTEXT);
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    let envelope: ITelegramApiEnvelope<T> | null = null;
    try {
      const parsed: unknown = await response.json();
      if (parsed !== null && typeof parsed === 'object' && 'ok' in parsed) {
        envelope = parsed as ITelegramApiEnvelope<T>;
      }
    } catch {
      envelope = null;
    }

    return {
      httpOk: response.ok,
      status: response.status,
      envelope,
    };
  }

  /** Заменяет токен бота в произвольной строке, чтобы исключить утечку в журнал. */
  private sanitize(text: string): string {
    const token = this.telegramConfig.botToken;
    if (!token) return text;
    return text.split(token).join(REDACTED_TOKEN);
  }

  /** Логирует безопасное описание ошибки и выбрасывает `CustomException` (принцип III). */
  private throwApiError(method: string, status: number, description?: string): never {
    const safeDescription = description ? `: ${this.sanitize(description)}` : '';
    this.logger.error(
      `Ошибка Telegram Bot API при вызове ${method} (HTTP ${status})${safeDescription}`,
      LOG_CONTEXT,
    );
    throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
  }

  /** Очищает закэшированный username бота (принцип IV). */
  public dispose(): void {
    this.cachedUsername = null;
    this.usernameResolved = false;
  }
}
