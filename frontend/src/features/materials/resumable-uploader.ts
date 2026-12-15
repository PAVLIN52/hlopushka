import type { AttachmentDto } from '@hlopushka/shared';

import { abortResumableUpload, completeResumableUpload, initResumableUpload } from './api';

const SINGLE_UPLOAD_THRESHOLD_BYTES = 32 * 1024 * 1024;
const DEFAULT_CHUNK_SIZE_BYTES = 8 * 1024 * 1024;
const RETRY_BACKOFF_MS = [500, 1500] as const;

/** Параметры прямой resumable-загрузки файла. */
export interface UploadFileResumableParams {
  projectId: string;
  file: File;
  relativePath?: string;
  taskId?: string;
  inboxItemId?: string;
  signal?: AbortSignal;
  onProgress?: (loadedBytes: number, totalBytes: number) => void;
  onStageChange?: (stage: 'uploading' | 'finalizing') => void;
}

/** Ошибка отмены загрузки пользователем или через `AbortSignal`. */
export class UploadAbortedError extends Error {
  constructor(message = 'Загрузка отменена') {
    super(message);
    this.name = 'UploadAbortedError';
  }
}

/** Внутренняя ошибка, допускающая автоматический повтор отправки чанка. */
class RetryableUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryableUploadError';
  }
}

/** Результат отправки одного PUT-запроса (целого файла или чанка). */
interface PutChunkResult {
  readonly completed: boolean;
  readonly providerFileId?: string;
  readonly nextOffset: number;
}

/** Параметры отправки одного PUT-запроса через `XMLHttpRequest`. */
interface SendPutRequestParams {
  readonly url: string;
  readonly body: Blob;
  readonly withCredentials: boolean;
  readonly contentRange?: string;
  readonly offset: number;
  readonly endExclusive: number;
  readonly totalBytes: number;
  readonly allowIntermediate308: boolean;
  readonly signal?: AbortSignal;
  readonly onProgress?: (loadedBytes: number, totalBytes: number) => void;
}

/** Извлекает `id` созданного файла из JSON-ответа провайдера, если он присутствует. */
function parseProviderFileId(responseText: string): string | undefined {
  if (!responseText) return undefined;
  try {
    const parsed: unknown = JSON.parse(responseText);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'id' in parsed &&
      typeof (parsed as { id?: unknown }).id === 'string'
    ) {
      const id = (parsed as { id: string }).id.trim();
      return id.length > 0 ? id : undefined;
    }
  } catch {
    // Ответ может быть пустым или не в формате JSON.
  }
  return undefined;
}

/** Извлекает текст ошибки из ответа сервера/провайдера или формирует запасное сообщение. */
function extractErrorMessage(responseText: string, status: number): string {
  if (responseText) {
    try {
      const parsed: unknown = JSON.parse(responseText);
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        'message' in parsed &&
        typeof (parsed as { message?: unknown }).message === 'string' &&
        (parsed as { message: string }).message.trim().length > 0
      ) {
        return (parsed as { message: string }).message.trim();
      }
    } catch {
      // Игнорируем не-JSON тело ошибки.
    }
  }
  return `Ошибка загрузки файла (HTTP ${status})`;
}

/** Вычисляет следующую позицию байта из заголовка `Range: bytes=0-<end>`, если он доступен. */
function parseNextOffsetFromRange(
  rangeHeader: string | null | undefined,
  fallbackOffset: number,
  totalBytes: number,
): number {
  if (!rangeHeader) return fallbackOffset;
  const match = /bytes=0-(\d+)/i.exec(rangeHeader);
  if (!match) return fallbackOffset;
  const lastAckByte = Number(match[1]);
  if (!Number.isFinite(lastAckByte) || lastAckByte < 0) return fallbackOffset;
  return Math.min(lastAckByte + 1, totalBytes);
}

/** Проверяет, подлежит ли HTTP-статус автоматическому повтору (429 или 5xx). */
function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

/** Ожидание между повторами с мгновенной отменой по `AbortSignal`. */
function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new UploadAbortedError());
  }

  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timerId);
      reject(new UploadAbortedError());
    };

    const timerId = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Выполняет одиночный PUT-запрос через `XMLHttpRequest` с отслеживанием прогресса и отмены. */
function sendPutOnce(params: SendPutRequestParams): Promise<PutChunkResult> {
  const {
    url,
    body,
    withCredentials,
    contentRange,
    offset,
    endExclusive,
    totalBytes,
    allowIntermediate308,
    signal,
    onProgress,
  } = params;

  if (signal?.aborted) {
    return Promise.reject(new UploadAbortedError());
  }

  return new Promise<PutChunkResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();

    const handleAbort = () => {
      xhr.abort();
    };

    const cleanup = () => {
      signal?.removeEventListener('abort', handleAbort);
    };

    xhr.open('PUT', url, true);
    xhr.withCredentials = withCredentials;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    if (contentRange) {
      xhr.setRequestHeader('Content-Range', contentRange);
    }

    if (xhr.upload) {
      xhr.upload.onprogress = (event: ProgressEvent) => {
        if (signal?.aborted) return;
        const loaded = Math.min(offset + event.loaded, totalBytes);
        onProgress?.(loaded, totalBytes);
      };
    }

    xhr.onload = () => {
      cleanup();
      const { status } = xhr;

      if (status === 200 || status === 201) {
        onProgress?.(totalBytes, totalBytes);
        resolve({
          completed: true,
          providerFileId: parseProviderFileId(xhr.responseText),
          nextOffset: totalBytes,
        });
        return;
      }

      if (status === 308 && allowIntermediate308) {
        const rangeHeader =
          typeof xhr.getResponseHeader === 'function' ? xhr.getResponseHeader('Range') : null;
        const nextOffset = parseNextOffsetFromRange(rangeHeader, endExclusive, totalBytes);
        onProgress?.(nextOffset, totalBytes);
        resolve({
          completed: false,
          nextOffset,
        });
        return;
      }

      const message = extractErrorMessage(xhr.responseText, status);
      if (isRetryableStatus(status)) {
        reject(new RetryableUploadError(message));
        return;
      }

      reject(new Error(message));
    };

    xhr.onerror = () => {
      cleanup();
      if (signal?.aborted) {
        reject(new UploadAbortedError());
        return;
      }
      reject(new RetryableUploadError('Сетевая ошибка при загрузке файла'));
    };

    xhr.ontimeout = () => {
      cleanup();
      if (signal?.aborted) {
        reject(new UploadAbortedError());
        return;
      }
      reject(new RetryableUploadError('Превышено время ожидания при загрузке файла'));
    };

    xhr.onabort = () => {
      cleanup();
      reject(new UploadAbortedError());
    };

    signal?.addEventListener('abort', handleAbort, { once: true });
    xhr.send(body);
  });
}

/** Выполняет PUT-запрос с автоматическими повторами (до 3 попыток с задержками 500 и 1500 мс). */
async function sendPutWithRetry(params: SendPutRequestParams): Promise<PutChunkResult> {
  const maxAttempts = RETRY_BACKOFF_MS.length + 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await sendPutOnce(params);
    } catch (error) {
      const isLastAttempt = attempt >= maxAttempts - 1;
      if (!(error instanceof RetryableUploadError) || params.signal?.aborted || isLastAttempt) {
        throw error;
      }
      await sleepWithAbort(RETRY_BACKOFF_MS[attempt], params.signal);
    }
  }

  throw new Error('Не удалось загрузить файл');
}

/**
 * Загружает файл через resumable-сессию:
 * 1) открывает сессию на бэкенде;
 * 2) отправляет байты одним PUT или чанками через `XMLHttpRequest` с повторами при сбоях;
 * 3) подтверждает завершение сессии и возвращает созданное вложение.
 */
export async function uploadFileResumable(
  params: UploadFileResumableParams,
): Promise<AttachmentDto> {
  const { projectId, file, relativePath, taskId, inboxItemId, signal, onProgress, onStageChange } =
    params;

  if (signal?.aborted) {
    throw new UploadAbortedError();
  }

  const session = await initResumableUpload(projectId, {
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    sizeBytes: file.size,
    taskId,
    inboxItemId,
    relativePath,
  });

  const abortSessionBestEffort = () => {
    void abortResumableUpload(projectId, session.sessionId).catch(() => {});
  };

  if (signal?.aborted) {
    abortSessionBestEffort();
    throw new UploadAbortedError();
  }

  try {
    onStageChange?.('uploading');

    const totalBytes = file.size;
    const withCredentials = !session.directToProvider;
    const chunkSize =
      session.chunkSizeBytes > 0 ? session.chunkSizeBytes : DEFAULT_CHUNK_SIZE_BYTES;
    const singleUploadLimit = Math.max(chunkSize, SINGLE_UPLOAD_THRESHOLD_BYTES);

    let providerFileId: string | undefined;

    if (totalBytes <= singleUploadLimit) {
      const result = await sendPutWithRetry({
        url: session.uploadUrl,
        body: file,
        withCredentials,
        offset: 0,
        endExclusive: totalBytes,
        totalBytes,
        allowIntermediate308: false,
        signal,
        onProgress,
      });
      providerFileId = result.providerFileId;
    } else {
      let offset = 0;

      while (offset < totalBytes) {
        if (signal?.aborted) {
          throw new UploadAbortedError();
        }

        const endExclusive = Math.min(offset + chunkSize, totalBytes);
        const endInclusive = endExclusive - 1;
        const chunk = file.slice(offset, endExclusive);

        const result = await sendPutWithRetry({
          url: session.uploadUrl,
          body: chunk,
          withCredentials,
          contentRange: `bytes ${offset}-${endInclusive}/${totalBytes}`,
          offset,
          endExclusive,
          totalBytes,
          allowIntermediate308: true,
          signal,
          onProgress,
        });

        if (result.completed) {
          providerFileId = result.providerFileId;
          break;
        }

        if (result.nextOffset <= offset || result.nextOffset >= totalBytes) {
          throw new Error('Сервер вернул некорректный статус продолжения загрузки (308)');
        }

        offset = result.nextOffset;
      }
    }

    if (signal?.aborted) {
      throw new UploadAbortedError();
    }

    onStageChange?.('finalizing');
    return await completeResumableUpload(
      projectId,
      session.sessionId,
      providerFileId ? { providerFileId } : {},
    );
  } catch (error) {
    if (error instanceof UploadAbortedError || signal?.aborted) {
      abortSessionBestEffort();
      throw error instanceof UploadAbortedError ? error : new UploadAbortedError();
    }
    throw error;
  }
}
