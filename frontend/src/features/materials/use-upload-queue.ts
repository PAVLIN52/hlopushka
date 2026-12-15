'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { AttachmentDto } from '@hlopushka/shared';

import { UploadAbortedError, uploadFileResumable } from './resumable-uploader';
import type {
  QueuedFileInput,
  UploadBatchResult,
  UploadItemStatus,
  UploadQueueItem,
  UploadQueueSummary,
  UploadTarget,
} from './upload-types';

const DEFAULT_CONCURRENCY = 3;
const SPEED_WINDOW_MS = 3000;
const MIN_SPEED_ELAPSED_MS = 500;
const SPEED_DECAY_INTERVAL_MS = 1000;

/** Параметры хука очереди загрузок `useUploadQueue`. */
export interface UseUploadQueueOptions {
  /** Максимальное число одновременно загружаемых файлов (по умолчанию 3). */
  concurrency?: number;
  /** Колбэк, вызываемый после успешного завершения загрузки каждого файла. */
  onItemComplete?: (attachment: AttachmentDto) => void;
}

/** Публичный API хука очереди загрузок `useUploadQueue`. */
export interface UseUploadQueueReturn {
  readonly items: readonly UploadQueueItem[];
  readonly summary: UploadQueueSummary;
  readonly enqueueAndUpload: (
    files: readonly QueuedFileInput[],
    target: UploadTarget,
  ) => Promise<UploadBatchResult>;
  readonly retryItem: (id: string) => void;
  readonly cancelItem: (id: string) => void;
  readonly cancelAll: () => void;
  readonly clearFinished: () => void;
  readonly reset: () => void;
}

/** Внутренняя запись элемента очереди со служебными ссылками на таргет, батч и `AbortController`. */
interface QueueEntry {
  readonly id: string;
  readonly file: File;
  readonly fileName: string;
  readonly relativePath?: string;
  readonly sizeBytes: number;
  loadedBytes: number;
  percent: number;
  status: UploadItemStatus;
  error?: string;
  attachment?: AttachmentDto;
  readonly target: UploadTarget;
  batchId: string | null;
  abortController: AbortController | null;
}

/** Трекер одного вызова `enqueueAndUpload` для ожидания завершения всех файлов пакета. */
interface BatchTracker {
  readonly pendingIds: Set<string>;
  readonly completed: AttachmentDto[];
  failed: number;
  cancelled: number;
  readonly resolve: (result: UploadBatchResult) => void;
}

/** Точка измерения скорости загрузки (приращение байт в момент времени `timestamp`). */
interface SpeedSample {
  readonly timestamp: number;
  readonly bytes: number;
}

/** Проверяет, переведён ли элемент очереди в статус `cancelled` внешним вызовом. */
function isEntryCancelled(entry: QueueEntry): boolean {
  return entry.status === 'cancelled';
}

/** Преобразует внутреннюю запись очереди в неизменяемый снимок `UploadQueueItem`. */
function toPublicItem(entry: QueueEntry): UploadQueueItem {
  return {
    id: entry.id,
    file: entry.file,
    fileName: entry.fileName,
    relativePath: entry.relativePath,
    sizeBytes: entry.sizeBytes,
    loadedBytes: entry.loadedBytes,
    percent: entry.percent,
    status: entry.status,
    error: entry.error,
    attachment: entry.attachment,
  };
}

/**
 * Вычисляет агрегированный прогресс по элементам очереди загрузки:
 * счётчики по статусам, суммарный объём и процент, скорость и оценку оставшегося времени (ETA).
 */
export function computeUploadQueueSummary(
  items: readonly UploadQueueItem[],
  speedBytesPerSec: number,
): UploadQueueSummary {
  let completedFiles = 0;
  let failedFiles = 0;
  let cancelledFiles = 0;
  let activeFiles = 0;
  let queuedFiles = 0;
  let totalBytes = 0;
  let loadedBytes = 0;
  let remainingBytes = 0;

  for (const item of items) {
    const safeSize = Math.max(0, item.sizeBytes);
    const clampedLoaded = Math.min(Math.max(0, item.loadedBytes), safeSize);

    switch (item.status) {
      case 'completed':
        completedFiles += 1;
        totalBytes += safeSize;
        loadedBytes += safeSize;
        break;
      case 'uploading':
      case 'finalizing':
        activeFiles += 1;
        totalBytes += safeSize;
        loadedBytes += clampedLoaded;
        remainingBytes += safeSize - clampedLoaded;
        break;
      case 'queued':
        queuedFiles += 1;
        totalBytes += safeSize;
        loadedBytes += clampedLoaded;
        remainingBytes += safeSize - clampedLoaded;
        break;
      case 'error':
        failedFiles += 1;
        totalBytes += safeSize;
        loadedBytes += clampedLoaded;
        break;
      case 'cancelled':
        cancelledFiles += 1;
        break;
    }
  }

  const isUploading = activeFiles > 0 || queuedFiles > 0;
  const percent = totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : 0;
  const normalizedSpeed =
    isUploading && Number.isFinite(speedBytesPerSec) && speedBytesPerSec > 0
      ? speedBytesPerSec
      : 0;
  const etaSeconds =
    isUploading && normalizedSpeed > 0 && remainingBytes > 0
      ? remainingBytes / normalizedSpeed
      : null;

  return {
    totalFiles: items.length,
    completedFiles,
    failedFiles,
    cancelledFiles,
    activeFiles,
    totalBytes,
    loadedBytes,
    percent,
    speedBytesPerSec: normalizedSpeed,
    etaSeconds,
    isUploading,
  };
}

/**
 * React-хук очереди параллельной resumable-загрузки файлов и папок:
 * - поддерживает пул одновременных загрузок (по умолчанию 3);
 * - считает скользящую скорость и ETA в 3-секундном окне;
 * - ставит защиту `beforeunload`, пока идёт загрузка;
 * - инвалидирует кеш вложений и «Пачки» проекта после завершения файлов.
 */
export function useUploadQueue(
  projectId: string,
  options?: UseUploadQueueOptions,
): UseUploadQueueReturn {
  const queryClient = useQueryClient();
  const concurrency = Math.max(1, options?.concurrency ?? DEFAULT_CONCURRENCY);

  const [items, setItems] = useState<UploadQueueItem[]>([]);
  const [speedBytesPerSec, setSpeedBytesPerSec] = useState<number>(0);

  const entriesRef = useRef<Map<string, QueueEntry>>(new Map());
  const orderRef = useRef<string[]>([]);
  const pendingQueueRef = useRef<string[]>([]);
  const batchesRef = useRef<Map<string, BatchTracker>>(new Map());
  const activeCountRef = useRef<number>(0);
  const nextIdRef = useRef<number>(0);

  const speedSamplesRef = useRef<SpeedSample[]>([]);
  const burstStartedAtRef = useRef<number | null>(null);
  const isUnmountedRef = useRef<boolean>(false);

  const onItemCompleteRef = useRef(options?.onItemComplete);
  useEffect(() => {
    onItemCompleteRef.current = options?.onItemComplete;
  }, [options?.onItemComplete]);

  const projectIdRef = useRef(projectId);
  useEffect(() => {
    projectIdRef.current = projectId;
  }, [projectId]);

  const concurrencyRef = useRef(concurrency);
  useEffect(() => {
    concurrencyRef.current = concurrency;
  }, [concurrency]);

  const syncItems = useCallback(() => {
    if (isUnmountedRef.current) return;
    const snapshot: UploadQueueItem[] = [];
    for (const id of orderRef.current) {
      const entry = entriesRef.current.get(id);
      if (entry) snapshot.push(toPublicItem(entry));
    }
    setItems(snapshot);
  }, []);

  const recomputeSpeed = useCallback((now: number) => {
    const cutoff = now - SPEED_WINDOW_MS;
    const samples = speedSamplesRef.current.filter((sample) => sample.timestamp >= cutoff);
    speedSamplesRef.current = samples;

    if (samples.length === 0) {
      if (!isUnmountedRef.current) setSpeedBytesPerSec(0);
      return;
    }

    let bytesInWindow = 0;
    for (const sample of samples) {
      bytesInWindow += sample.bytes;
    }

    const windowStart = Math.max(
      cutoff,
      burstStartedAtRef.current ?? samples[0].timestamp,
    );
    const elapsedMs = Math.max(now - windowStart, MIN_SPEED_ELAPSED_MS);
    const nextSpeed = Math.round((bytesInWindow / elapsedMs) * 1000);

    if (!isUnmountedRef.current) {
      setSpeedBytesPerSec(nextSpeed);
    }
  }, []);

  const recordSpeedDelta = useCallback(
    (deltaBytes: number) => {
      if (deltaBytes <= 0) return;
      const now = Date.now();
      if (burstStartedAtRef.current === null) {
        burstStartedAtRef.current = now;
      }
      speedSamplesRef.current.push({ timestamp: now, bytes: deltaBytes });
      recomputeSpeed(now);
    },
    [recomputeSpeed],
  );

  const resetSpeed = useCallback(() => {
    speedSamplesRef.current = [];
    burstStartedAtRef.current = null;
    if (!isUnmountedRef.current) {
      setSpeedBytesPerSec(0);
    }
  }, []);

  const settleBatchItem = useCallback(
    (
      entry: QueueEntry,
      outcome:
        | { readonly type: 'completed'; readonly attachment: AttachmentDto }
        | { readonly type: 'failed' }
        | { readonly type: 'cancelled' },
    ) => {
      if (!entry.batchId) return;
      const batch = batchesRef.current.get(entry.batchId);
      if (!batch || !batch.pendingIds.has(entry.id)) return;

      batch.pendingIds.delete(entry.id);
      if (outcome.type === 'completed') {
        batch.completed.push(outcome.attachment);
      } else if (outcome.type === 'failed') {
        batch.failed += 1;
      } else {
        batch.cancelled += 1;
      }

      if (batch.pendingIds.size === 0) {
        batchesRef.current.delete(entry.batchId);
        batch.resolve({
          completed: batch.completed,
          failed: batch.failed,
          cancelled: batch.cancelled,
        });
      }
    },
    [],
  );

  const pumpQueueRef = useRef<() => void>(() => {});

  const runEntry = useCallback(
    async (entry: QueueEntry) => {
      activeCountRef.current += 1;
      const controller = new AbortController();
      const targetProjectId = projectIdRef.current;

      entry.status = 'uploading';
      entry.error = undefined;
      entry.loadedBytes = 0;
      entry.percent = 0;
      entry.abortController = controller;

      if (burstStartedAtRef.current === null) {
        burstStartedAtRef.current = Date.now();
      }

      let lastReportedLoaded = 0;
      syncItems();

      try {
        const attachment = await uploadFileResumable({
          projectId: targetProjectId,
          file: entry.file,
          relativePath: entry.relativePath,
          taskId: entry.target.taskId,
          inboxItemId: entry.target.inboxItemId,
          signal: controller.signal,
          onProgress: (loadedBytes, totalBytes) => {
            if (entry.status !== 'uploading' && entry.status !== 'finalizing') return;
            const clampedLoaded = Math.min(Math.max(0, loadedBytes), entry.sizeBytes);
            const delta = clampedLoaded - lastReportedLoaded;
            if (delta > 0) {
              lastReportedLoaded = clampedLoaded;
              recordSpeedDelta(delta);
            }
            entry.loadedBytes = clampedLoaded;
            entry.percent =
              totalBytes > 0 ? Math.min(100, Math.round((clampedLoaded / totalBytes) * 100)) : 100;
            syncItems();
          },
          onStageChange: (stage) => {
            if (entry.status === 'cancelled') return;
            entry.status = stage;
            if (stage === 'finalizing') {
              const delta = entry.sizeBytes - lastReportedLoaded;
              if (delta > 0) {
                lastReportedLoaded = entry.sizeBytes;
                recordSpeedDelta(delta);
              }
              entry.loadedBytes = entry.sizeBytes;
              entry.percent = 100;
            }
            syncItems();
          },
        });

        entry.status = 'completed';
        entry.loadedBytes = entry.sizeBytes;
        entry.percent = 100;
        entry.attachment = attachment;
        entry.error = undefined;
        entry.abortController = null;

        void queryClient.invalidateQueries({ queryKey: ['project-attachments', targetProjectId] });
        void queryClient.invalidateQueries({ queryKey: ['project-inbox', targetProjectId] });
        onItemCompleteRef.current?.(attachment);
        settleBatchItem(entry, { type: 'completed', attachment });
      } catch (error) {
        entry.abortController = null;
        if (
          error instanceof UploadAbortedError ||
          controller.signal.aborted ||
          isEntryCancelled(entry)
        ) {
          entry.status = 'cancelled';
          entry.error = undefined;
          settleBatchItem(entry, { type: 'cancelled' });
        } else {
          entry.status = 'error';
          entry.error =
            error instanceof Error && error.message ? error.message : 'Не удалось загрузить файл';
          settleBatchItem(entry, { type: 'failed' });
        }
      } finally {
        activeCountRef.current = Math.max(0, activeCountRef.current - 1);
        if (activeCountRef.current === 0 && pendingQueueRef.current.length === 0) {
          resetSpeed();
        }
        syncItems();
        pumpQueueRef.current();
      }
    },
    [queryClient, recordSpeedDelta, resetSpeed, settleBatchItem, syncItems],
  );

  const pumpQueue = useCallback(() => {
    const maxConcurrency = concurrencyRef.current;

    while (activeCountRef.current < maxConcurrency && pendingQueueRef.current.length > 0) {
      const nextId = pendingQueueRef.current.shift();
      if (!nextId) break;
      const entry = entriesRef.current.get(nextId);
      if (!entry || entry.status !== 'queued') continue;
      void runEntry(entry);
    }
  }, [runEntry]);

  useEffect(() => {
    pumpQueueRef.current = pumpQueue;
  }, [pumpQueue]);

  const enqueueAndUpload = useCallback(
    (files: readonly QueuedFileInput[], target: UploadTarget): Promise<UploadBatchResult> => {
      if (files.length === 0) {
        return Promise.resolve({ completed: [], failed: 0, cancelled: 0 });
      }

      const batchId = `batch-${++nextIdRef.current}`;
      const pendingIds = new Set<string>();

      for (const item of files) {
        const id = `upload-${++nextIdRef.current}`;
        const entry: QueueEntry = {
          id,
          file: item.file,
          fileName: item.file.name,
          relativePath: item.relativePath,
          sizeBytes: item.file.size,
          loadedBytes: 0,
          percent: 0,
          status: 'queued',
          target: { taskId: target.taskId, inboxItemId: target.inboxItemId },
          batchId,
          abortController: null,
        };
        entriesRef.current.set(id, entry);
        orderRef.current.push(id);
        pendingQueueRef.current.push(id);
        pendingIds.add(id);
      }

      const batchPromise = new Promise<UploadBatchResult>((resolve) => {
        batchesRef.current.set(batchId, {
          pendingIds,
          completed: [],
          failed: 0,
          cancelled: 0,
          resolve,
        });
      });

      syncItems();
      pumpQueue();

      return batchPromise;
    },
    [pumpQueue, syncItems],
  );

  const retryItem = useCallback(
    (id: string) => {
      const entry = entriesRef.current.get(id);
      if (!entry || (entry.status !== 'error' && entry.status !== 'cancelled')) return;

      entry.status = 'queued';
      entry.loadedBytes = 0;
      entry.percent = 0;
      entry.error = undefined;
      entry.attachment = undefined;
      entry.batchId = null;
      entry.abortController = null;

      pendingQueueRef.current.push(id);
      syncItems();
      pumpQueue();
    },
    [pumpQueue, syncItems],
  );

  const cancelItem = useCallback(
    (id: string) => {
      const entry = entriesRef.current.get(id);
      if (!entry) return;

      if (entry.status === 'queued') {
        pendingQueueRef.current = pendingQueueRef.current.filter((queuedId) => queuedId !== id);
        entry.status = 'cancelled';
        entry.error = undefined;
        settleBatchItem(entry, { type: 'cancelled' });
        if (activeCountRef.current === 0 && pendingQueueRef.current.length === 0) {
          resetSpeed();
        }
        syncItems();
        return;
      }

      if (entry.status === 'uploading' || entry.status === 'finalizing') {
        entry.status = 'cancelled';
        entry.error = undefined;
        entry.abortController?.abort();
        syncItems();
      }
    },
    [resetSpeed, settleBatchItem, syncItems],
  );

  const cancelAll = useCallback(() => {
    pendingQueueRef.current = [];

    for (const entry of entriesRef.current.values()) {
      if (entry.status === 'queued') {
        entry.status = 'cancelled';
        entry.error = undefined;
        settleBatchItem(entry, { type: 'cancelled' });
      } else if (entry.status === 'uploading' || entry.status === 'finalizing') {
        entry.status = 'cancelled';
        entry.error = undefined;
        entry.abortController?.abort();
      }
    }

    resetSpeed();
    syncItems();
  }, [resetSpeed, settleBatchItem, syncItems]);

  const clearFinished = useCallback(() => {
    const remainingOrder: string[] = [];
    for (const id of orderRef.current) {
      const entry = entriesRef.current.get(id);
      if (!entry) continue;
      if (entry.status === 'completed' || entry.status === 'error' || entry.status === 'cancelled') {
        entriesRef.current.delete(id);
      } else {
        remainingOrder.push(id);
      }
    }
    orderRef.current = remainingOrder;
    syncItems();
  }, [syncItems]);

  const reset = useCallback(() => {
    cancelAll();
    entriesRef.current.clear();
    orderRef.current = [];
    syncItems();
  }, [cancelAll, syncItems]);

  const summary = useMemo(
    () => computeUploadQueueSummary(items, speedBytesPerSec),
    [items, speedBytesPerSec],
  );

  // Предупреждение браузера о закрытии вкладки, пока идёт загрузка.
  useEffect(() => {
    if (!summary.isUploading) return;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [summary.isUploading]);

  // Периодическое затухание скорости, если прогресс временно остановился.
  useEffect(() => {
    if (!summary.isUploading) return;

    const intervalId = window.setInterval(() => {
      recomputeSpeed(Date.now());
    }, SPEED_DECAY_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [recomputeSpeed, summary.isUploading]);

  // Отмена активных загрузок при размонтировании компонента.
  useEffect(() => {
    isUnmountedRef.current = false;
    const entries = entriesRef.current;
    const batches = batchesRef.current;

    return () => {
      isUnmountedRef.current = true;
      pendingQueueRef.current = [];
      for (const entry of entries.values()) {
        if (entry.status === 'uploading' || entry.status === 'finalizing') {
          entry.status = 'cancelled';
          entry.abortController?.abort();
        }
      }
      for (const batch of batches.values()) {
        batch.cancelled += batch.pendingIds.size;
        batch.pendingIds.clear();
        batch.resolve({
          completed: batch.completed,
          failed: batch.failed,
          cancelled: batch.cancelled,
        });
      }
      batches.clear();
    };
  }, []);

  return {
    items,
    summary,
    enqueueAndUpload,
    retryItem,
    cancelItem,
    cancelAll,
    clearFinished,
    reset,
  };
}
