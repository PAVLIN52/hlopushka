import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  StorageProvider,
  type AttachmentDto,
  type ResumableUploadSessionDto,
} from '@hlopushka/shared';

import * as materialsApi from './api';
import { UploadAbortedError, uploadFileResumable } from './resumable-uploader';
import type { UploadQueueItem } from './upload-types';
import { computeUploadQueueSummary } from './use-upload-queue';

/** Создаёт элемент очереди `UploadQueueItem` для проверки агрегации прогресса. */
function makeQueueItem(overrides: Partial<UploadQueueItem>): UploadQueueItem {
  const sizeBytes = overrides.sizeBytes ?? 1000;
  const fileName = overrides.fileName ?? 'clip.mp4';
  const file = new File([new Uint8Array(0)], fileName, { type: 'video/mp4' });
  Object.defineProperty(file, 'size', { value: sizeBytes, configurable: true });

  return {
    id: 'item-1',
    file,
    fileName,
    sizeBytes,
    loadedBytes: 0,
    percent: 0,
    status: 'queued',
    ...overrides,
  };
}

/** Создаёт тестовый `File` произвольного виртуального размера с поддержкой `slice()`. */
function makeVirtualFile(name: string, sizeBytes: number, type = 'video/mp4'): File {
  const file = new File(['x'], name, { type });
  Object.defineProperty(file, 'size', { value: sizeBytes, configurable: true });
  file.slice = (start = 0, end = sizeBytes) => {
    const chunkSize = Math.max(0, end - start);
    const blob = new Blob(['c']);
    Object.defineProperty(blob, 'size', { value: chunkSize, configurable: true });
    return blob;
  };
  return file;
}

const SAMPLE_ATTACHMENT: AttachmentDto = {
  id: 'att-1',
  projectId: 'proj-1',
  taskId: 'task-1',
  inboxItemId: null,
  provider: StorageProvider.GOOGLE_DRIVE,
  providerFileId: 'drive-file-999',
  name: 'A001.mp4',
  relativePath: 'День 1/A001.mp4',
  folderWebViewLink: 'https://drive.google.com/drive/folders/day-1',
  mimeType: 'video/mp4',
  sizeBytes: 1024,
  webViewLink: 'https://drive.google.com/file/d/drive-file-999/view',
  uploadedBy: { id: 'u-1', name: 'Оператор' },
  createdAt: '2026-12-15T12:00:00.000Z',
};

/** Записанный вызов `XMLHttpRequest` для ассертов в тестах. */
interface RecordedXhr {
  method: string;
  url: string;
  withCredentials: boolean;
  headers: Record<string, string>;
  body: Blob | null;
  aborted: boolean;
  instance: MockXMLHttpRequest;
}

type XhrSendHandler = (xhr: MockXMLHttpRequest, record: RecordedXhr) => void;

/** Типизированный мок `XMLHttpRequest` для тестирования `uploadFileResumable`. */
class MockXMLHttpRequest {
  static handler: XhrSendHandler = () => {};
  static calls: RecordedXhr[] = [];

  status = 0;
  responseText = '';
  withCredentials = false;
  responseHeaders: Record<string, string> = {};

  upload: { onprogress: ((event: ProgressEvent) => void) | null } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;

  private record: RecordedXhr = {
    method: '',
    url: '',
    withCredentials: false,
    headers: {},
    body: null,
    aborted: false,
    instance: this,
  };

  open(method: string, url: string): void {
    this.record.method = method;
    this.record.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.record.headers[name] = value;
  }

  getResponseHeader(name: string): string | null {
    const key = Object.keys(this.responseHeaders).find(
      (header) => header.toLowerCase() === name.toLowerCase(),
    );
    return key ? this.responseHeaders[key] : null;
  }

  send(body: Blob | null): void {
    this.record.withCredentials = this.withCredentials;
    this.record.body = body;
    MockXMLHttpRequest.calls.push(this.record);
    MockXMLHttpRequest.handler(this, this.record);
  }

  abort(): void {
    this.record.aborted = true;
    this.onabort?.();
  }

  emitUploadProgress(loaded: number, total: number): void {
    const event = { loaded, total, lengthComputable: true } as ProgressEvent;
    this.upload.onprogress?.(event);
  }

  complete(status: number, responseText = '', responseHeaders: Record<string, string> = {}): void {
    this.status = status;
    this.responseText = responseText;
    this.responseHeaders = responseHeaders;
    this.onload?.();
  }

  failNetwork(): void {
    this.onerror?.();
  }
}

describe('computeUploadQueueSummary', () => {
  it('возвращает нулевую сводку для пустой очереди', () => {
    expect(computeUploadQueueSummary([], 5000)).toEqual({
      totalFiles: 0,
      completedFiles: 0,
      failedFiles: 0,
      cancelledFiles: 0,
      activeFiles: 0,
      totalBytes: 0,
      loadedBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      isUploading: false,
    });
  });

  it('корректно агрегирует смешанные статусы, скорость, ETA и флаг isUploading', () => {
    const items: UploadQueueItem[] = [
      makeQueueItem({ id: '1', status: 'completed', sizeBytes: 1000, loadedBytes: 1000, percent: 100 }),
      makeQueueItem({ id: '2', status: 'uploading', sizeBytes: 2000, loadedBytes: 500, percent: 25 }),
      makeQueueItem({ id: '3', status: 'finalizing', sizeBytes: 500, loadedBytes: 500, percent: 100 }),
      makeQueueItem({ id: '4', status: 'queued', sizeBytes: 1500, loadedBytes: 0, percent: 0 }),
      makeQueueItem({ id: '5', status: 'error', sizeBytes: 1000, loadedBytes: 200, percent: 20, error: 'Сбой' }),
      makeQueueItem({ id: '6', status: 'cancelled', sizeBytes: 4000, loadedBytes: 300, percent: 8 }),
    ];

    // totalBytes = 1000 + 2000 + 500 + 1500 + 1000 = 6000 (cancelled исключён)
    // loadedBytes = 1000 + 500 + 500 + 0 + 200 = 2200 -> Math.round(2200/6000 * 100) = 37%
    // remainingBytes (uploading + finalizing + queued) = (2000-500) + (500-500) + 1500 = 3000
    // speed = 1000 Б/с -> etaSeconds = 3
    const summary = computeUploadQueueSummary(items, 1000);

    expect(summary).toEqual({
      totalFiles: 6,
      completedFiles: 1,
      failedFiles: 1,
      cancelledFiles: 1,
      activeFiles: 2,
      totalBytes: 6000,
      loadedBytes: 2200,
      percent: 37,
      speedBytesPerSec: 1000,
      etaSeconds: 3,
      isUploading: true,
    });
  });

  it('сбрасывает isUploading, скорость и ETA, когда нет активных и ожидающих файлов', () => {
    const items: UploadQueueItem[] = [
      makeQueueItem({ id: '1', status: 'completed', sizeBytes: 2000, loadedBytes: 2000, percent: 100 }),
      makeQueueItem({ id: '2', status: 'cancelled', sizeBytes: 3000, loadedBytes: 0, percent: 0 }),
    ];

    const summary = computeUploadQueueSummary(items, 2500);
    expect(summary.isUploading).toBe(false);
    expect(summary.speedBytesPerSec).toBe(0);
    expect(summary.etaSeconds).toBeNull();
    expect(summary.percent).toBe(100);
    expect(summary.totalBytes).toBe(2000);
    expect(summary.loadedBytes).toBe(2000);
  });

  it('возвращает etaSeconds = null при нулевой скорости загрузки', () => {
    const items: UploadQueueItem[] = [
      makeQueueItem({ id: '1', status: 'queued', sizeBytes: 5000, loadedBytes: 0 }),
    ];

    const summary = computeUploadQueueSummary(items, 0);
    expect(summary.isUploading).toBe(true);
    expect(summary.etaSeconds).toBeNull();
  });
});

describe('uploadFileResumable', () => {
  beforeEach(() => {
    MockXMLHttpRequest.calls = [];
    MockXMLHttpRequest.handler = () => {};
    vi.stubGlobal('XMLHttpRequest', MockXMLHttpRequest);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('выполняет одиночный PUT для небольшого файла, шлёт прогресс и подтверждает загрузку', async () => {
    const session: ResumableUploadSessionDto = {
      sessionId: 'sess-single',
      provider: StorageProvider.GOOGLE_DRIVE,
      uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=1',
      directToProvider: true,
      chunkSizeBytes: 8 * 1024 * 1024,
      folderWebViewLink: 'https://drive.google.com/drive/folders/day-1',
      expiresAt: '2026-12-15T15:00:00.000Z',
    };

    const initSpy = vi.spyOn(materialsApi, 'initResumableUpload').mockResolvedValue(session);
    const completeSpy = vi
      .spyOn(materialsApi, 'completeResumableUpload')
      .mockResolvedValue(SAMPLE_ATTACHMENT);
    const abortSpy = vi.spyOn(materialsApi, 'abortResumableUpload').mockResolvedValue(undefined);

    MockXMLHttpRequest.handler = (xhr) => {
      xhr.emitUploadProgress(512, 1024);
      xhr.complete(200, JSON.stringify({ id: 'drive-file-999' }));
    };

    const file = makeVirtualFile('A001.mp4', 1024);
    const progressEvents: Array<[number, number]> = [];
    const stages: Array<'uploading' | 'finalizing'> = [];

    const result = await uploadFileResumable({
      projectId: 'proj-1',
      file,
      relativePath: 'День 1/A001.mp4',
      taskId: 'task-1',
      onProgress: (loaded, total) => progressEvents.push([loaded, total]),
      onStageChange: (stage) => stages.push(stage),
    });

    expect(result).toEqual(SAMPLE_ATTACHMENT);
    expect(initSpy).toHaveBeenCalledWith('proj-1', {
      fileName: 'A001.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 1024,
      taskId: 'task-1',
      inboxItemId: undefined,
      relativePath: 'День 1/A001.mp4',
    });

    expect(MockXMLHttpRequest.calls).toHaveLength(1);
    const call = MockXMLHttpRequest.calls[0];
    expect(call.method).toBe('PUT');
    expect(call.url).toBe(session.uploadUrl);
    expect(call.withCredentials).toBe(false);
    expect(call.headers['Content-Type']).toBe('application/octet-stream');
    expect(call.headers['Content-Range']).toBeUndefined();

    expect(progressEvents).toEqual([
      [512, 1024],
      [1024, 1024],
    ]);
    expect(stages).toEqual(['uploading', 'finalizing']);
    expect(completeSpy).toHaveBeenCalledWith('proj-1', 'sess-single', {
      providerFileId: 'drive-file-999',
    });
    expect(abortSpy).not.toHaveBeenCalled();
  });

  it('выполняет чанковую загрузку 308 → 200 для файлов больше 32 МБ с заголовками Content-Range', async () => {
    const chunkSize = 16 * 1024 * 1024;
    const totalSize = 40 * 1024 * 1024; // 3 чанка: 16 МБ, 16 МБ, 8 МБ

    const session: ResumableUploadSessionDto = {
      sessionId: 'sess-chunked',
      provider: StorageProvider.LOCAL_DEV,
      uploadUrl: 'http://localhost:4000/api/projects/proj-1/attachments/upload-sessions/sess-chunked/chunk',
      directToProvider: false,
      chunkSizeBytes: chunkSize,
      folderWebViewLink: null,
      expiresAt: '2026-12-15T15:00:00.000Z',
    };

    vi.spyOn(materialsApi, 'initResumableUpload').mockResolvedValue(session);
    const completeSpy = vi
      .spyOn(materialsApi, 'completeResumableUpload')
      .mockResolvedValue(SAMPLE_ATTACHMENT);

    let chunkIndex = 0;
    MockXMLHttpRequest.handler = (xhr, record) => {
      chunkIndex += 1;
      const chunkBytes = record.body?.size ?? 0;
      xhr.emitUploadProgress(Math.floor(chunkBytes / 2), chunkBytes);

      if (chunkIndex < 3) {
        xhr.complete(308);
      } else {
        xhr.complete(200, JSON.stringify({ id: 'local-42' }));
      }
    };

    const file = makeVirtualFile('RAW_4K.mov', totalSize, 'video/quicktime');
    const progressEvents: Array<[number, number]> = [];

    const result = await uploadFileResumable({
      projectId: 'proj-1',
      file,
      onProgress: (loaded, total) => progressEvents.push([loaded, total]),
    });

    expect(result).toEqual(SAMPLE_ATTACHMENT);
    expect(MockXMLHttpRequest.calls).toHaveLength(3);

    expect(MockXMLHttpRequest.calls[0].withCredentials).toBe(true);
    expect(MockXMLHttpRequest.calls[0].headers['Content-Range']).toBe(
      `bytes 0-${16 * 1024 * 1024 - 1}/${totalSize}`,
    );
    expect(MockXMLHttpRequest.calls[1].headers['Content-Range']).toBe(
      `bytes ${16 * 1024 * 1024}-${32 * 1024 * 1024 - 1}/${totalSize}`,
    );
    expect(MockXMLHttpRequest.calls[2].headers['Content-Range']).toBe(
      `bytes ${32 * 1024 * 1024}-${totalSize - 1}/${totalSize}`,
    );

    expect(progressEvents).toEqual([
      [8 * 1024 * 1024, totalSize],
      [16 * 1024 * 1024, totalSize],
      [24 * 1024 * 1024, totalSize],
      [32 * 1024 * 1024, totalSize],
      [36 * 1024 * 1024, totalSize],
      [totalSize, totalSize],
    ]);

    expect(completeSpy).toHaveBeenCalledWith('proj-1', 'sess-chunked', {
      providerFileId: 'local-42',
    });
  });

  it('корректно прерывает XHR и очищает сессию на сервере при отмене через AbortSignal', async () => {
    const session: ResumableUploadSessionDto = {
      sessionId: 'sess-abort',
      provider: StorageProvider.GOOGLE_DRIVE,
      uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=2',
      directToProvider: true,
      chunkSizeBytes: 8 * 1024 * 1024,
      folderWebViewLink: null,
      expiresAt: '2026-12-15T15:00:00.000Z',
    };

    vi.spyOn(materialsApi, 'initResumableUpload').mockResolvedValue(session);
    const completeSpy = vi
      .spyOn(materialsApi, 'completeResumableUpload')
      .mockResolvedValue(SAMPLE_ATTACHMENT);
    const abortSpy = vi.spyOn(materialsApi, 'abortResumableUpload').mockResolvedValue(undefined);

    const controller = new AbortController();

    MockXMLHttpRequest.handler = (xhr) => {
      xhr.emitUploadProgress(256, 1024);
      controller.abort();
    };

    const file = makeVirtualFile('cancel-me.mp4', 1024);

    await expect(
      uploadFileResumable({
        projectId: 'proj-1',
        file,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(UploadAbortedError);

    expect(MockXMLHttpRequest.calls).toHaveLength(1);
    expect(MockXMLHttpRequest.calls[0].aborted).toBe(true);
    expect(abortSpy).toHaveBeenCalledWith('proj-1', 'sess-abort');
    expect(completeSpy).not.toHaveBeenCalled();
  });

  it('повторяет отправку при временной ошибке 503 и завершает загрузку при успехе', async () => {
    vi.useFakeTimers();

    const session: ResumableUploadSessionDto = {
      sessionId: 'sess-retry',
      provider: StorageProvider.GOOGLE_DRIVE,
      uploadUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=3',
      directToProvider: true,
      chunkSizeBytes: 8 * 1024 * 1024,
      folderWebViewLink: null,
      expiresAt: '2026-12-15T15:00:00.000Z',
    };

    vi.spyOn(materialsApi, 'initResumableUpload').mockResolvedValue(session);
    const completeSpy = vi
      .spyOn(materialsApi, 'completeResumableUpload')
      .mockResolvedValue(SAMPLE_ATTACHMENT);

    let attempt = 0;
    MockXMLHttpRequest.handler = (xhr) => {
      attempt += 1;
      if (attempt === 1) {
        xhr.complete(503, JSON.stringify({ message: 'Service Unavailable' }));
      } else {
        xhr.complete(200, JSON.stringify({ id: 'drive-retried' }));
      }
    };

    const file = makeVirtualFile('retry.mp4', 2048);
    const uploadPromise = uploadFileResumable({ projectId: 'proj-1', file });

    await vi.advanceTimersByTimeAsync(500);
    const result = await uploadPromise;

    expect(result).toEqual(SAMPLE_ATTACHMENT);
    expect(MockXMLHttpRequest.calls).toHaveLength(2);
    expect(completeSpy).toHaveBeenCalledWith('proj-1', 'sess-retry', {
      providerFileId: 'drive-retried',
    });

    vi.useRealTimers();
  });
});
