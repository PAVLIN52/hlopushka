'use client';

import { Folder, Paperclip, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import type { CreateInboxItemDto } from '@hlopushka/shared';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';

import { FormField } from '@/components/auth/form-field';
import { UploadDropzone } from '@/components/materials/upload-dropzone';
import { UploadProgressPanel } from '@/components/materials/upload-progress-panel';
import { toFieldErrors } from '@/features/auth/field-errors';
import { detectTopFolderName } from '@/features/materials/folder-entries';
import { formatFileSize, isValidHttpUrl } from '@/features/materials/format-file-size';
import type { QueuedFileInput } from '@/features/materials/upload-types';
import { useCreateInboxItem } from '@/features/materials/use-inbox';
import { useUploadQueue } from '@/features/materials/use-upload-queue';

export interface CreateMaterialDialogProps {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function pluralizeFiles(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return 'файлов';
  if (mod10 === 1) return 'файл';
  if (mod10 >= 2 && mod10 <= 4) return 'файла';
  return 'файлов';
}

function getStagedFileKey(item: QueuedFileInput): string {
  return `${item.relativePath ?? item.file.name}::${item.file.size}::${item.file.lastModified}`;
}

/** Диалог добавления нового материала в «Пачку» проекта (название, ссылка и/или файлы и папки). */
export function CreateMaterialDialog({ projectId, open, onOpenChange }: CreateMaterialDialogProps) {
  const [isUploading, setIsUploading] = useState(false);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isUploading) {
      toast.warning('Дождитесь окончания загрузки или нажмите «Отменить всё»');
      return;
    }
    if (!nextOpen) {
      setIsUploading(false);
    }
    onOpenChange(nextOpen);
  };

  const handleCompleteClose = () => {
    setIsUploading(false);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        data-testid="create-material-dialog"
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
      >
        {open && (
          <CreateMaterialFormContent
            projectId={projectId}
            onClose={handleCompleteClose}
            onUploadingChange={setIsUploading}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface CreateMaterialFormContentProps {
  projectId: string;
  onClose: () => void;
  onUploadingChange: (isUploading: boolean) => void;
}

function CreateMaterialFormContent({
  projectId,
  onClose,
  onUploadingChange,
}: CreateMaterialFormContentProps) {
  const createInboxItem = useCreateInboxItem(projectId);
  const uploadQueue = useUploadQueue(projectId);

  const [title, setTitle] = useState('');
  const [externalUrl, setExternalUrl] = useState('');
  const [externalLinkName, setExternalLinkName] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<QueuedFileInput[]>([]);
  const [createdInboxItemId, setCreatedInboxItemId] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const onUploadingChangeRef = useRef(onUploadingChange);
  onUploadingChangeRef.current = onUploadingChange;

  useEffect(() => {
    onUploadingChangeRef.current(uploadQueue.summary.isUploading);
  }, [uploadQueue.summary.isUploading]);

  useEffect(() => {
    return () => {
      onUploadingChangeRef.current(false);
    };
  }, []);

  const trimmedTitle = title.trim();
  const trimmedUrl = externalUrl.trim();

  const localTitleError =
    touched && trimmedTitle.length === 0
      ? 'Введите название материала'
      : touched && trimmedTitle.length > 200
        ? 'Название не должно превышать 200 символов'
        : undefined;

  const localUrlError =
    touched && trimmedUrl.length > 0 && !isValidHttpUrl(trimmedUrl)
      ? 'Укажите корректную ссылку, начинающуюся с http:// или https://'
      : undefined;

  const { fields, common } = createInboxItem.error
    ? toFieldErrors(createInboxItem.error)
    : { fields: {}, common: null };

  const isUploading = uploadQueue.summary.isUploading;
  const isBusy = createInboxItem.isPending || isUploading;
  const isMaterialCreated = createdInboxItemId !== null;

  const stagedFolderName = useMemo(
    () => detectTopFolderName(selectedFiles),
    [selectedFiles],
  );
  const stagedTotalBytes = useMemo(
    () => selectedFiles.reduce((acc, item) => acc + item.file.size, 0),
    [selectedFiles],
  );

  const handleFilesSelected = (incoming: readonly QueuedFileInput[]) => {
    if (incoming.length === 0) return;

    setSelectedFiles((prev) => {
      const seen = new Set(prev.map(getStagedFileKey));
      const merged = [...prev];
      for (const item of incoming) {
        const key = getStagedFileKey(item);
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(item);
        }
      }
      return merged;
    });

    if (title.trim().length === 0) {
      const detectedFolder = detectTopFolderName(incoming);
      if (detectedFolder) {
        setTitle(detectedFolder);
      }
    }
  };

  const handleRemoveStagedFile = (keyToRemove: string) => {
    setSelectedFiles((prev) => prev.filter((item) => getStagedFileKey(item) !== keyToRemove));
  };

  const handleClearStagedFiles = () => {
    setSelectedFiles([]);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (isMaterialCreated && selectedFiles.length === 0) {
      if (!isUploading) {
        onClose();
      }
      return;
    }

    setTouched(true);

    if (trimmedTitle.length === 0 || trimmedTitle.length > 200) return;
    if (trimmedUrl.length > 0 && !isValidHttpUrl(trimmedUrl)) return;

    const trimmedLinkName = externalLinkName.trim();

    const dto: CreateInboxItemDto = {
      title: trimmedTitle,
      ...(trimmedUrl ? { externalUrl: trimmedUrl } : {}),
      ...(trimmedUrl && trimmedLinkName ? { externalLinkName: trimmedLinkName } : {}),
    };

    try {
      let targetInboxItemId = createdInboxItemId;
      if (!targetInboxItemId) {
        const created = await createInboxItem.mutateAsync(dto);
        targetInboxItemId = created.id;
        setCreatedInboxItemId(created.id);
      }

      if (selectedFiles.length === 0) {
        onClose();
        return;
      }

      const filesToUpload = selectedFiles;
      setSelectedFiles([]);

      const batchResult = await uploadQueue.enqueueAndUpload(filesToUpload, {
        inboxItemId: targetInboxItemId,
      });

      if (batchResult.failed === 0 && batchResult.cancelled === 0) {
        toast.success(
          batchResult.completed.length === 1
            ? 'Файл загружен'
            : `Загружено файлов: ${batchResult.completed.length}`,
        );
        onClose();
      }
    } catch {
      // Ошибка создания материала отображается через state мутации и toast в хуке.
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Новый материал в «Пачку»</DialogTitle>
        <DialogDescription>
          Сохраните правки клиента, референс, ссылку, файлы или целую папку — позже материал можно
          перевести в задачу на доске в один клик.
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit} noValidate className="grid gap-4">
        {common && (
          <Alert variant="destructive">
            <AlertDescription>{common}</AlertDescription>
          </Alert>
        )}

        <FormField
          id="material-title"
          data-testid="material-title-input"
          label="Название"
          placeholder="Например, Правки по цвету от заказчика"
          autoFocus
          maxLength={200}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          error={localTitleError ?? fields.title}
          disabled={isBusy || isMaterialCreated}
        />

        <div className="grid gap-3 rounded-lg border bg-muted/30 p-3">
          <p className="text-xs font-medium text-muted-foreground">Внешняя ссылка (опционально)</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField
              id="material-external-url"
              data-testid="material-external-url-input"
              label="Ссылка (URL)"
              type="url"
              placeholder="https://drive.google.com/..."
              maxLength={1000}
              value={externalUrl}
              onChange={(event) => setExternalUrl(event.target.value)}
              error={localUrlError ?? fields.externalUrl}
              disabled={isBusy || isMaterialCreated}
            />

            <FormField
              id="material-external-link-name"
              data-testid="material-external-link-name-input"
              label="Название ссылки"
              placeholder="Например, Папка исходников"
              maxLength={255}
              value={externalLinkName}
              onChange={(event) => setExternalLinkName(event.target.value)}
              error={fields.externalLinkName}
              disabled={isBusy || isMaterialCreated}
            />
          </div>
        </div>

        <div className="grid gap-2">
          <Label>Файлы / папки (опционально)</Label>

          {!isMaterialCreated && (
            <UploadDropzone
              fileInputTestId="material-file-input"
              onFilesSelected={handleFilesSelected}
              disabled={isBusy}
            />
          )}

          {selectedFiles.length > 0 && (
            <div
              data-testid="material-staged-files"
              className="grid gap-2 rounded-lg border bg-background p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                  {stagedFolderName ? (
                    <>
                      <Folder
                        className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
                        aria-hidden="true"
                      />
                      <span className="truncate">
                        {stagedFolderName} — {selectedFiles.length}{' '}
                        {pluralizeFiles(selectedFiles.length)} ({formatFileSize(stagedTotalBytes)})
                      </span>
                    </>
                  ) : (
                    <>
                      <Paperclip className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>
                        Выбрано: {selectedFiles.length} {pluralizeFiles(selectedFiles.length)} (
                        {formatFileSize(stagedTotalBytes)})
                      </span>
                    </>
                  )}
                </div>

                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={handleClearStagedFiles}
                  disabled={isBusy}
                >
                  Очистить
                </Button>
              </div>

              <ul className="grid max-h-40 gap-1 overflow-y-auto pr-0.5">
                {selectedFiles.map((item) => {
                  const key = getStagedFileKey(item);
                  const displayName = item.relativePath ?? item.file.name;
                  return (
                    <li
                      key={key}
                      className="flex items-center justify-between gap-2 rounded-md bg-muted/30 px-2 py-1 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-foreground" title={displayName}>
                          {displayName}
                        </span>
                        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                          {formatFileSize(item.file.size)}
                        </span>
                      </div>

                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Убрать ${displayName}`}
                        onClick={() => handleRemoveStagedFile(key)}
                        disabled={isBusy}
                      >
                        <X className="size-3" aria-hidden="true" />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <UploadProgressPanel
            items={uploadQueue.items}
            summary={uploadQueue.summary}
            onRetry={uploadQueue.retryItem}
            onCancel={uploadQueue.cancelItem}
            onCancelAll={uploadQueue.cancelAll}
          />
        </div>

        <DialogFooter>
          {isMaterialCreated ? (
            <Button type="button" onClick={onClose} disabled={isUploading}>
              {isUploading ? 'Загружаем файлы…' : 'Готово'}
            </Button>
          ) : (
            <>
              <DialogClose render={<Button type="button" variant="outline" disabled={isBusy} />}>
                Отмена
              </DialogClose>
              <Button type="submit" data-testid="create-material-submit" disabled={isBusy}>
                {isUploading
                  ? 'Загружаем файлы…'
                  : createInboxItem.isPending
                    ? 'Сохраняем…'
                    : 'Добавить материал'}
              </Button>
            </>
          )}
        </DialogFooter>
      </form>
    </>
  );
}
