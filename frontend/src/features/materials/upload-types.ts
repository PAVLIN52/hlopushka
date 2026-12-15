import type { AttachmentDto } from '@hlopushka/shared';

/** Файл, подготовленный к загрузке (с опциональным относительным путём внутри папки). */
export interface QueuedFileInput {
  readonly file: File;
  /** Относительный путь внутри загруженной папки (например, «День 1/Камера A/A001.mp4»). */
  readonly relativePath?: string;
}

/** Результат разбора выбранных или перетащенных файлов и папок. */
export interface ExtractedFilesResult {
  readonly files: readonly QueuedFileInput[];
  readonly skippedSystemFiles: number;
  readonly skippedEmptyFiles: number;
}

/** Статус одного файла в очереди загрузки. */
export type UploadItemStatus =
  | 'queued'
  | 'uploading'
  | 'finalizing'
  | 'completed'
  | 'error'
  | 'cancelled';

/** Состояние одного элемента в очереди загрузки. */
export interface UploadQueueItem {
  readonly id: string;
  readonly file: File;
  readonly fileName: string;
  readonly relativePath?: string;
  readonly sizeBytes: number;
  readonly loadedBytes: number;
  readonly percent: number;
  readonly status: UploadItemStatus;
  readonly error?: string;
  readonly attachment?: AttachmentDto;
}

/** Агрегированный прогресс по всей очереди загрузки. */
export interface UploadQueueSummary {
  readonly totalFiles: number;
  readonly completedFiles: number;
  readonly failedFiles: number;
  readonly cancelledFiles: number;
  readonly activeFiles: number;
  readonly totalBytes: number;
  readonly loadedBytes: number;
  readonly percent: number;
  /** Текущая скорость загрузки в байтах в секунду. */
  readonly speedBytesPerSec: number;
  /** Оценка оставшегося времени в секундах (`null`, если пока невозможно оценить). */
  readonly etaSeconds: number | null;
  /** `true`, пока в очереди есть хотя бы один активный или ожидающий файл. */
  readonly isUploading: boolean;
}

/** Целевая сущность (задача или материал «Пачки») для привязки загружаемых файлов. */
export interface UploadTarget {
  readonly taskId?: string;
  readonly inboxItemId?: string;
}

/** Итог пакетной загрузки файлов. */
export interface UploadBatchResult {
  readonly completed: readonly AttachmentDto[];
  readonly failed: number;
  readonly cancelled: number;
}

/** Группа вложений, загруженных в составе одной корневой папки. */
export interface AttachmentFolderGroup {
  readonly folderName: string;
  readonly folderWebViewLink: string | null;
  readonly items: readonly AttachmentDto[];
  readonly totalBytes: number;
}
