'use client';

import { FolderUp, Loader2, Upload } from 'lucide-react';
import {
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type InputHTMLAttributes,
} from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';

import {
  extractQueuedFilesFromDataTransfer,
  extractQueuedFilesFromFileList,
} from '@/features/materials/folder-entries';
import type { ExtractedFilesResult, QueuedFileInput } from '@/features/materials/upload-types';
import { cn } from '@/lib/utils';

export interface UploadDropzoneProps {
  onFilesSelected: (
    files: readonly QueuedFileInput[],
    meta?: { skippedSystemFiles: number; skippedEmptyFiles: number },
  ) => void;
  disabled?: boolean;
  compact?: boolean;
  fileInputTestId?: string;
  folderInputTestId?: string;
  dropzoneTestId?: string;
}

const FOLDER_INPUT_ATTRS = {
  webkitdirectory: '',
  directory: '',
} as InputHTMLAttributes<HTMLInputElement>;

function formatSkippedEmptyMessage(count: number): string {
  if (count === 1) {
    return 'Пропущен 1 пустой файл (0 Б)';
  }
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 < 11 || mod100 > 14) {
    if (mod10 >= 2 && mod10 <= 4) {
      return `Пропущено ${count} пустых файла (0 Б)`;
    }
  }
  return `Пропущено ${count} пустых файлов (0 Б)`;
}

/** Зона перетаскивания и выбора нескольких файлов или целых папок. */
export function UploadDropzone({
  onFilesSelected,
  disabled = false,
  compact = false,
  fileInputTestId,
  folderInputTestId,
  dropzoneTestId,
}: UploadDropzoneProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);

  const [isDragging, setIsDragging] = useState(false);
  const [isScanningDrop, setIsScanningDrop] = useState(false);

  const isDisabled = disabled || isScanningDrop;

  const deliverExtracted = (result: ExtractedFilesResult) => {
    if (result.skippedEmptyFiles > 0) {
      toast.info(formatSkippedEmptyMessage(result.skippedEmptyFiles));
    }

    if (result.files.length > 0) {
      onFilesSelected(result.files, {
        skippedSystemFiles: result.skippedSystemFiles,
        skippedEmptyFiles: result.skippedEmptyFiles,
      });
    }
  };

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files;
    if (fileList && fileList.length > 0) {
      const extracted = extractQueuedFilesFromFileList(fileList);
      deliverExtracted(extracted);
    }
    event.target.value = '';
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (isDisabled) return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (isDisabled) return;
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);

    if (isDisabled) return;

    setIsScanningDrop(true);
    try {
      const extracted = await extractQueuedFilesFromDataTransfer(event.dataTransfer);
      deliverExtracted(extracted);
    } catch {
      toast.error('Не удалось прочитать перетащенные файлы');
    } finally {
      setIsScanningDrop(false);
    }
  };

  return (
    <div
      data-testid={dropzoneTestId ?? 'upload-dropzone'}
      data-dragging={isDragging ? 'true' : undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        'rounded-lg border border-dashed transition-colors',
        compact ? 'grid gap-2 p-2.5' : 'grid gap-2.5 p-4',
        isDragging
          ? 'border-primary bg-primary/5 ring-2 ring-primary/20'
          : 'border-border bg-muted/20 hover:border-muted-foreground/40',
        isDisabled && 'opacity-60',
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        data-testid={fileInputTestId ?? 'upload-files-input'}
        className="hidden"
        onChange={handleInputChange}
        disabled={isDisabled}
      />

      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...FOLDER_INPUT_ATTRS}
        data-testid={folderInputTestId ?? 'upload-folder-input'}
        className="hidden"
        onChange={handleInputChange}
        disabled={isDisabled}
      />

      <div
        className={cn(
          'flex flex-wrap items-center gap-2',
          compact ? 'justify-between' : 'flex-col justify-center text-center',
        )}
      >
        <div
          className={cn(
            'flex items-center gap-2',
            !compact && 'flex-col gap-1.5',
          )}
        >
          {isScanningDrop ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              Читаем содержимое папки…
            </span>
          ) : (
            <p className="text-xs text-muted-foreground">
              Перетащите сюда файлы или целую папку (до 10 ГБ на файл)
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size={compact ? 'xs' : 'sm'}
            onClick={() => fileInputRef.current?.click()}
            disabled={isDisabled}
          >
            <Upload aria-hidden="true" />
            Выбрать файлы
          </Button>

          <Button
            type="button"
            variant="outline"
            size={compact ? 'xs' : 'sm'}
            onClick={() => folderInputRef.current?.click()}
            disabled={isDisabled}
          >
            <FolderUp aria-hidden="true" />
            Выбрать папку
          </Button>
        </div>
      </div>
    </div>
  );
}
