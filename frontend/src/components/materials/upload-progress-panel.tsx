'use client';

import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RotateCcw,
  X,
} from 'lucide-react';

import { Button } from '@/components/ui/button';

import { formatEta, formatUploadSpeed } from '@/features/materials/folder-entries';
import { formatFileSize } from '@/features/materials/format-file-size';
import type {
  UploadItemStatus,
  UploadQueueItem,
  UploadQueueSummary,
} from '@/features/materials/upload-types';
import { cn } from '@/lib/utils';

export interface UploadProgressPanelProps {
  items: readonly UploadQueueItem[];
  summary: UploadQueueSummary;
  onRetry: (id: string) => void;
  onCancel: (id: string) => void;
  onCancelAll: () => void;
  onClearFinished?: () => void;
}

function getItemStatusText(item: UploadQueueItem): string {
  switch (item.status) {
    case 'queued':
      return 'В очереди';
    case 'uploading':
      return `Загрузка ${item.percent}%`;
    case 'finalizing':
      return 'Сохранение…';
    case 'completed':
      return 'Готово';
    case 'error':
      return 'Ошибка';
    case 'cancelled':
      return 'Отменено';
  }
}

function getItemStatusClassName(status: UploadItemStatus): string {
  switch (status) {
    case 'completed':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'error':
      return 'text-destructive';
    case 'uploading':
    case 'finalizing':
      return 'text-primary';
    case 'queued':
    case 'cancelled':
      return 'text-muted-foreground';
  }
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** Панель прогресса загрузки очереди файлов с предупреждением о закрытии вкладки. */
export function UploadProgressPanel({
  items,
  summary,
  onRetry,
  onCancel,
  onCancelAll,
  onClearFinished,
}: UploadProgressPanelProps) {
  if (items.length === 0) {
    return null;
  }

  const percent = clampPercent(summary.percent);
  const etaText = summary.isUploading ? formatEta(summary.etaSeconds) : null;
  const speedText =
    summary.isUploading && summary.speedBytesPerSec > 0
      ? formatUploadSpeed(summary.speedBytesPerSec)
      : null;

  const isAllCompleted =
    !summary.isUploading &&
    summary.completedFiles === summary.totalFiles &&
    summary.failedFiles === 0 &&
    summary.cancelledFiles === 0;
  const hasOnlyErrors =
    !summary.isUploading && summary.failedFiles > 0 && summary.completedFiles === 0;

  return (
    <div className="grid gap-2.5">
      {summary.isUploading && (
        <div
          role="alert"
          data-testid="upload-do-not-close-warning"
          className="flex items-start gap-2.5 rounded-lg border border-amber-500/60 bg-amber-50 px-3 py-2.5 text-amber-950 dark:border-amber-500/50 dark:bg-amber-950/50 dark:text-amber-100"
        >
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
            aria-hidden="true"
          />
          <div className="grid gap-0.5 text-xs leading-snug">
            <p className="font-semibold">
              Не закрывайте и не обновляйте сайт, пока файлы загружаются на Google Диск
            </p>
            <p className="text-amber-800 dark:text-amber-200/90">
              Загрузка идёт напрямую в облако — закрытие вкладки прервёт передачу.
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-2.5 rounded-lg border bg-background p-3">
        <div data-testid="upload-overall-progress" className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
              <span className="font-semibold tabular-nums text-foreground">{percent}%</span>
              <span className="text-muted-foreground tabular-nums">
                {formatFileSize(summary.loadedBytes)} из {formatFileSize(summary.totalBytes)}
              </span>
              <span className="text-muted-foreground" aria-hidden="true">
                ·
              </span>
              <span className="text-muted-foreground tabular-nums">
                {summary.completedFiles} из {summary.totalFiles} файлов
              </span>
              {speedText && (
                <>
                  <span className="text-muted-foreground" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-muted-foreground tabular-nums">{speedText}</span>
                </>
              )}
              {etaText && (
                <>
                  <span className="text-muted-foreground" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-muted-foreground tabular-nums">{etaText}</span>
                </>
              )}
            </div>

            {summary.isUploading ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="upload-cancel-all"
                onClick={onCancelAll}
              >
                Отменить всё
              </Button>
            ) : onClearFinished ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-testid="upload-clear-finished"
                onClick={onClearFinished}
              >
                Скрыть
              </Button>
            ) : null}
          </div>

          <div
            role="progressbar"
            aria-label="Общий прогресс загрузки"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className={cn(
                'h-full rounded-full transition-[width] duration-200 ease-out',
                hasOnlyErrors
                  ? 'bg-destructive'
                  : isAllCompleted
                    ? 'bg-emerald-600 dark:bg-emerald-500'
                    : 'bg-primary',
              )}
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>

        <ul className="grid max-h-56 gap-1.5 overflow-y-auto pr-0.5">
          {items.map((item) => {
            const displayName = item.relativePath ?? item.fileName;
            const isActive = item.status === 'uploading' || item.status === 'finalizing';
            const canCancel = item.status === 'queued' || item.status === 'uploading';
            const canRetry = item.status === 'error' || item.status === 'cancelled';
            const itemPercent = item.status === 'finalizing' ? 100 : clampPercent(item.percent);

            return (
              <li
                key={item.id}
                data-testid={`upload-item-${item.id}`}
                className="grid gap-1 rounded-md border bg-muted/20 px-2.5 py-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-foreground" title={displayName}>
                      {displayName}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px]">
                      <span className="text-muted-foreground tabular-nums">
                        {formatFileSize(item.sizeBytes)}
                      </span>
                      <span className="text-muted-foreground" aria-hidden="true">
                        ·
                      </span>
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 font-medium tabular-nums',
                          getItemStatusClassName(item.status),
                        )}
                      >
                        {isActive && (
                          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                        )}
                        {item.status === 'completed' && (
                          <CheckCircle2 className="size-3" aria-hidden="true" />
                        )}
                        {item.status === 'error' && (
                          <AlertCircle className="size-3" aria-hidden="true" />
                        )}
                        {getItemStatusText(item)}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {canRetry && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => onRetry(item.id)}
                      >
                        <RotateCcw className="size-3" aria-hidden="true" />
                        Повторить
                      </Button>
                    )}

                    {canCancel && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Отменить загрузку ${displayName}`}
                        title="Отменить"
                        onClick={() => onCancel(item.id)}
                      >
                        <X className="size-3" aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </div>

                {isActive && (
                  <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        'h-full rounded-full bg-primary transition-[width] duration-150 ease-out',
                        item.status === 'finalizing' && 'animate-pulse',
                      )}
                      style={{ width: `${itemPercent}%` }}
                    />
                  </div>
                )}

                {item.status === 'error' && item.error && (
                  <p className="text-[11px] text-destructive">{item.error}</p>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
