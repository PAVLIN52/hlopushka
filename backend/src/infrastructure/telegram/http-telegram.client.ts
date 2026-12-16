import { readFile, realpath, stat } from 'node:fs/promises';
import { sep } from 'node:path';

import { CustomException, ErrorCodes } from '@/core/exceptions';
import { AppLogger } from '@/core/patterns/singleton';

import { ITelegramConfig } from '@/config/app.config';

import {
  IDownloadedTelegramFile,
  IEditTelegramMessageInput,
  ISendTelegramMessageInput,
  ITelegramClient,
  ITelegramDownloadFileOptions,
  ITelegramUpdate,
} from './telegram-client.interface';

const LOG_CONTEXT = 'Telegram';
const DEFAULT_POLL_TIMEOUT_SECONDS = 20;
const POLL_TIMEOUT_BUFFER_SECONDS = 15;
const API_REQUEST_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const ALLOWED_UPDATES: readonly string[] = ['message', 'callback_query'];
const MESSAGE_NOT_MODIFIED_MARKER = 'message is not modified';
const REDACTED_TOKEN = '[REDACTED]';

/** Конфигурация `HttpTelegramClient` с поддержкой опционального каталога локального Bot API Server. */
export interface IHttpTelegramClientConfig extends ITelegramConfig {
  readonly localDataDir?: string | null;
}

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

/** Проверяет, является ли ошибка файловой системы ошибкой отсутствия файла (`ENOENT`). */
function isEnoentError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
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

  private readonly localDataDir: string | null;

  private cachedUsername: string | null = null;

  private usernameResolved = false;

  /**
   * @param telegramConfig проверенная конфигурация Telegram-бота из `AppConfig`
   */
  constructor(private readonly telegramConfig: IHttpTelegramClientConfig) {
    this.apiBaseUrl = telegramConfig.apiBaseUrl.replace(/\/+$/, '');
    const trimmedDir = telegramConfig.localDataDir?.trim();
    this.localDataDir = trimmedDir && trimmedDir.length > 0 ? trimmedDir : null;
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
   * Скачивает файл по `file_id` через `getFile` с жёстким ограничением размера `maxBytes`.
   *
   * Чтение с локального диска выполняется ТОЛЬКО при явно настроенном `localDataDir`
   * и после канонизации пути через `realpath` (защита от обхода каталога и симлинков).
   * По HTTP загрузка идёт потоком с контролем `Content-Length`, таймаутом и немедленным
   * прерыванием при превышении `maxBytes`.
   */
  public async downloadFile(
    fileId: string,
    options?: ITelegramDownloadFileOptions,
  ): Promise<IDownloadedTelegramFile> {
    const maxBytes =
      options?.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
        ? Math.floor(options.maxBytes)
        : DEFAULT_MAX_DOWNLOAD_BYTES;

    const fileInfo = await this.callApi<ITelegramGetFileResult>(
      'getFile',
      { file_id: fileId },
      options?.signal,
    );
    const filePath = fileInfo.file_path?.trim();
    if (!filePath) {
      this.logger.error('Telegram Bot API getFile не вернул file_path', LOG_CONTEXT);
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    if (typeof fileInfo.file_size === 'number' && fileInfo.file_size > maxBytes) {
      this.logger.warn(
        `Файл Telegram ${fileId} превышает лимит размера (${fileInfo.file_size} > ${maxBytes} Б)`,
        LOG_CONTEXT,
      );
      throw new CustomException(
        'Размер файла Telegram превышает допустимый лимит',
        fileInfo.file_size,
        ErrorCodes.FILE_TOO_LARGE,
      );
    }

    if (this.localDataDir !== null && filePath.startsWith('/')) {
      const localFile = await this.tryReadLocalTelegramFile(filePath, maxBytes);
      if (localFile !== null) {
        return localFile;
      }
    }

    const normalizedPath = filePath.replace(/^\/+/, '');
    const downloadUrl = `${this.apiBaseUrl}/file/bot${this.telegramConfig.botToken}/${normalizedPath}`;
    const signal = this.buildTimeoutSignal(DOWNLOAD_TIMEOUT_MS, options?.signal);

    let response: Response;
    try {
      response = await fetch(downloadUrl, { method: 'GET', signal });
    } catch (error: unknown) {
      const safeReason = this.sanitize(error instanceof Error ? error.message : 'Сетевая ошибка');
      this.logger.error(`Сбой сети при скачивании файла Telegram: ${safeReason}`, LOG_CONTEXT);
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      this.logger.error(
        `Ошибка скачивания файла Telegram: HTTP ${response.status}`,
        LOG_CONTEXT,
      );
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    const rawContentLength = response.headers?.get('content-length');
    if (rawContentLength) {
      const contentLength = Number(rawContentLength);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        await response.body?.cancel().catch(() => undefined);
        this.logger.warn(
          `Content-Length файла Telegram превышает лимит (${contentLength} > ${maxBytes} Б)`,
          LOG_CONTEXT,
        );
        throw new CustomException(
          'Размер файла Telegram превышает допустимый лимит',
          contentLength,
          ErrorCodes.FILE_TOO_LARGE,
        );
      }
    }

    return this.readResponseWithLimit(response, maxBytes);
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
    const effectivePollSeconds = timeoutSeconds ?? DEFAULT_POLL_TIMEOUT_SECONDS;
    const payload: Record<string, unknown> = {
      ...(offset !== undefined ? { offset } : {}),
      timeout: effectivePollSeconds,
      allowed_updates: ALLOWED_UPDATES,
    };
    const requestTimeoutMs = (effectivePollSeconds + POLL_TIMEOUT_BUFFER_SECONDS) * 1000;

    const updates = await this.callApi<ITelegramUpdate[]>(
      'getUpdates',
      payload,
      signal,
      requestTimeoutMs,
    );
    return Array.isArray(updates) ? updates : [];
  }

  /** Безопасно читает локальный файл Local Bot API Server строго внутри `localDataDir`. */
  private async tryReadLocalTelegramFile(
    filePath: string,
    maxBytes: number,
  ): Promise<IDownloadedTelegramFile | null> {
    if (!this.localDataDir) return null;

    let realBaseDir: string;
    try {
      realBaseDir = await realpath(this.localDataDir);
    } catch (error: unknown) {
      const safeReason = this.sanitize(error instanceof Error ? error.message : 'Ошибка каталога');
      this.logger.error(
        `Не удалось разрешить TELEGRAM_LOCAL_DATA_DIR: ${safeReason}`,
        LOG_CONTEXT,
      );
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    let realFilePath: string;
    try {
      realFilePath = await realpath(filePath);
    } catch (error: unknown) {
      if (isEnoentError(error)) {
        return null;
      }
      const safeReason = this.sanitize(error instanceof Error ? error.message : 'Ошибка доступа');
      this.logger.error(`Ошибка проверки локального файла Telegram: ${safeReason}`, LOG_CONTEXT);
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    const basePrefix = realBaseDir.endsWith(sep) ? realBaseDir : `${realBaseDir}${sep}`;
    if (!realFilePath.startsWith(basePrefix)) {
      this.logger.warn(
        'Отклонён локальный file_path Telegram вне разрешённого каталога localDataDir',
        LOG_CONTEXT,
      );
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    let fileStat;
    try {
      fileStat = await stat(realFilePath);
    } catch (error: unknown) {
      if (isEnoentError(error)) {
        return null;
      }
      const safeReason = this.sanitize(error instanceof Error ? error.message : 'Ошибка stat');
      this.logger.error(`Ошибка stat локального файла Telegram: ${safeReason}`, LOG_CONTEXT);
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    if (!fileStat.isFile()) {
      this.logger.warn('Локальный file_path Telegram не является обычным файлом', LOG_CONTEXT);
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }

    if (fileStat.size > maxBytes) {
      this.logger.warn(
        `Локальный файл Telegram превышает лимит размера (${fileStat.size} > ${maxBytes} Б)`,
        LOG_CONTEXT,
      );
      throw new CustomException(
        'Размер файла Telegram превышает допустимый лимит',
        fileStat.size,
        ErrorCodes.FILE_TOO_LARGE,
      );
    }

    const localBuffer = await readFile(realFilePath);
    if (localBuffer.length > maxBytes) {
      throw new CustomException(
        'Размер файла Telegram превышает допустимый лимит',
        localBuffer.length,
        ErrorCodes.FILE_TOO_LARGE,
      );
    }

    return { buffer: localBuffer, sizeBytes: localBuffer.length };
  }

  /** Потоково читает тело HTTP-ответа, немедленно прерывая чтение при превышении `maxBytes`. */
  private async readResponseWithLimit(
    response: Response,
    maxBytes: number,
  ): Promise<IDownloadedTelegramFile> {
    if (response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            this.logger.warn(
              `Поток файла Telegram превысил лимит размера (${totalBytes} > ${maxBytes} Б)`,
              LOG_CONTEXT,
            );
            throw new CustomException(
              'Размер файла Telegram превышает допустимый лимит',
              totalBytes,
              ErrorCodes.FILE_TOO_LARGE,
            );
          }

          chunks.push(value);
        }
      } catch (error: unknown) {
        if (error instanceof CustomException) {
          throw error;
        }
        await reader.cancel().catch(() => undefined);
        const safeReason = this.sanitize(
          error instanceof Error ? error.message : 'Ошибка чтения потока',
        );
        this.logger.error(`Ошибка чтения тела файла Telegram: ${safeReason}`, LOG_CONTEXT);
        throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
      }

      const buffer = Buffer.concat(chunks, totalBytes);
      return { buffer, sizeBytes: buffer.length };
    }

    try {
      const arrayBuffer = await response.arrayBuffer();
      if (arrayBuffer.byteLength > maxBytes) {
        this.logger.warn(
          `Тело файла Telegram превысило лимит размера (${arrayBuffer.byteLength} > ${maxBytes} Б)`,
          LOG_CONTEXT,
        );
        throw new CustomException(
          'Размер файла Telegram превышает допустимый лимит',
          arrayBuffer.byteLength,
          ErrorCodes.FILE_TOO_LARGE,
        );
      }
      const buffer = Buffer.from(arrayBuffer);
      return { buffer, sizeBytes: buffer.length };
    } catch (error: unknown) {
      if (error instanceof CustomException) {
        throw error;
      }
      const safeReason = this.sanitize(
        error instanceof Error ? error.message : 'Ошибка чтения потока',
      );
      this.logger.error(`Ошибка чтения тела файла Telegram: ${safeReason}`, LOG_CONTEXT);
      throw new CustomException('Ошибка Telegram Bot API', null, ErrorCodes.INTERNAL);
    }
  }

  /** Объединяет таймаут запроса и опциональный `AbortSignal` вызывающей стороны. */
  private buildTimeoutSignal(timeoutMs: number, callerSignal?: AbortSignal): AbortSignal {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    if (!callerSignal) {
      return timeoutSignal;
    }
    return AbortSignal.any([callerSignal, timeoutSignal]);
  }

  /** Выполняет POST-запрос к методу Telegram Bot API и проверяет статус ответа. */
  private async callApi<T>(
    method: string,
    payload?: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs: number = API_REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    const raw = await this.requestApi<T>(method, payload, signal, timeoutMs);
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
    timeoutMs: number = API_REQUEST_TIMEOUT_MS,
  ): Promise<ITelegramRawResponse<T>> {
    const url = `${this.apiBaseUrl}/bot${this.telegramConfig.botToken}/${method}`;
    const effectiveSignal = this.buildTimeoutSignal(timeoutMs, signal);

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
        signal: effectiveSignal,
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
