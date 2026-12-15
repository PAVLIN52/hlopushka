'use client';

import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Film,
  Folder,
  Image as ImageIcon,
  Link2,
  Loader2,
  Music,
  Paperclip,
  Plus,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { StorageProvider, type AttachmentDto } from '@hlopushka/shared';

import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { UploadDropzone } from '@/components/materials/upload-dropzone';
import { UploadProgressPanel } from '@/components/materials/upload-progress-panel';
import { groupAttachmentsByFolder } from '@/features/materials/folder-entries';
import {
  formatFileSize,
  getAttachmentKind,
  isValidHttpUrl,
  type AttachmentKind,
} from '@/features/materials/format-file-size';
import type { AttachmentFolderGroup, QueuedFileInput } from '@/features/materials/upload-types';
import {
  useCreateExternalLinkAttachment,
  useDeleteAttachment,
  useDeleteFolderAttachments,
} from '@/features/materials/use-attachments';
import { useUploadQueue } from '@/features/materials/use-upload-queue';
import { cn } from '@/lib/utils';

export interface AttachmentListProps {
  projectId: string;
  attachments: AttachmentDto[];
  taskId?: string;
  inboxItemId?: string;
  canUpload?: boolean;
  canDelete?: boolean;
  compact?: boolean;
  onUploadingChange?: (isUploading: boolean) => void;
}

const PROVIDER_LABELS: Readonly<Record<StorageProvider, string>> = {
  [StorageProvider.GOOGLE_DRIVE]: 'Google Диск',
  [StorageProvider.LOCAL_DEV]: 'Локальный файл',
  [StorageProvider.EXTERNAL_LINK]: 'Ссылка',
};

function pluralizeFiles(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return 'файлов';
  if (mod10 === 1) return 'файл';
  if (mod10 >= 2 && mod10 <= 4) return 'файла';
  return 'файлов';
}

function formatFolderSubpath(item: AttachmentDto, folderName: string): string {
  const raw = item.relativePath?.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!raw) return item.name;
  const prefix = `${folderName}/`;
  const withoutRoot = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
  if (!withoutRoot) return item.name;
  const segments = withoutRoot.split('/').filter(Boolean);
  return segments.length > 0 ? segments.join(' / ') : item.name;
}

function AttachmentKindIcon({
  mimeType,
  provider,
  className,
}: {
  mimeType: string;
  provider: StorageProvider;
  className?: string;
}) {
  const kind: AttachmentKind = getAttachmentKind(mimeType, provider);

  switch (kind) {
    case 'link':
      return <Link2 className={className} aria-hidden="true" />;
    case 'video':
      return <Film className={className} aria-hidden="true" />;
    case 'image':
      return <ImageIcon className={className} aria-hidden="true" />;
    case 'audio':
      return <Music className={className} aria-hidden="true" />;
    case 'pdf':
      return <FileText className={className} aria-hidden="true" />;
    default:
      return <Paperclip className={className} aria-hidden="true" />;
  }
}

interface AttachmentRowProps {
  item: AttachmentDto;
  displayName?: string;
  compact: boolean;
  canDelete: boolean;
  isDeleting: boolean;
  onDelete: (attachmentId: string) => void;
  nested?: boolean;
}

function AttachmentRow({
  item,
  displayName,
  compact,
  canDelete,
  isDeleting,
  onDelete,
  nested = false,
}: AttachmentRowProps) {
  const label = displayName ?? item.name;
  const sourceLabel = PROVIDER_LABELS[item.provider];
  const sizeLabel = item.sizeBytes > 0 ? formatFileSize(item.sizeBytes) : null;

  return (
    <li
      data-testid={`attachment-item-${item.id}`}
      className={cn(
        'flex items-center justify-between gap-2 transition-colors hover:bg-muted/30',
        nested
          ? 'px-2.5 py-1.5'
          : cn('rounded-lg border bg-background', compact ? 'px-2.5 py-1.5' : 'px-3 py-2'),
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className={cn(
            'flex shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground',
            compact || nested ? 'size-7' : 'size-8',
          )}
        >
          <AttachmentKindIcon
            mimeType={item.mimeType}
            provider={item.provider}
            className={compact || nested ? 'size-3.5' : 'size-4'}
          />
        </span>

        <div className="min-w-0">
          <a
            href={item.webViewLink}
            target="_blank"
            rel="noopener noreferrer"
            className="block truncate text-sm font-medium text-foreground underline-offset-2 hover:underline"
            title={label}
          >
            {label}
          </a>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
            <span>{sourceLabel}</span>
            {sizeLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span>{sizeLabel}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="truncate">{item.uploadedBy.name}</span>
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <a
          href={item.webViewLink}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Открыть ${label}`}
          title="Открыть в новой вкладке"
          className={buttonVariants({
            variant: 'ghost',
            size: compact || nested ? 'icon-xs' : 'icon-sm',
          })}
        >
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </a>

        {canDelete && (
          <Button
            type="button"
            variant="ghost"
            size={compact || nested ? 'icon-xs' : 'icon-sm'}
            data-testid={`attachment-delete-${item.id}`}
            aria-label={`Удалить ${label}`}
            title="Удалить вложение"
            onClick={() => onDelete(item.id)}
            disabled={isDeleting}
            className="text-muted-foreground hover:text-destructive"
          >
            {isDeleting ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Trash2 className="size-3.5" aria-hidden="true" />
            )}
          </Button>
        )}
      </div>
    </li>
  );
}

interface FolderGroupCardProps {
  group: AttachmentFolderGroup;
  expanded: boolean;
  onToggle: () => void;
  compact: boolean;
  canDelete: boolean;
  deletingId: string | null;
  isDeletePending: boolean;
  isDeletingFolder: boolean;
  onDelete: (attachmentId: string) => void;
  onRequestDeleteFolder: (group: AttachmentFolderGroup) => void;
}

function FolderGroupCard({
  group,
  expanded,
  onToggle,
  compact,
  canDelete,
  deletingId,
  isDeletePending,
  isDeletingFolder,
  onDelete,
  onRequestDeleteFolder,
}: FolderGroupCardProps) {
  const countLabel = `${group.items.length} ${pluralizeFiles(group.items.length)}`;
  const badgeText =
    group.totalBytes > 0 ? `${countLabel} · ${formatFileSize(group.totalBytes)}` : countLabel;

  return (
    <div
      data-testid="attachment-folder-group"
      className="overflow-hidden rounded-lg border bg-background"
    >
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-2 bg-muted/20',
          compact ? 'px-2.5 py-2' : 'px-3 py-2.5',
        )}
      >
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:underline"
        >
          {expanded ? (
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <Folder className="size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <span className="truncate text-sm font-medium text-foreground" title={group.folderName}>
            {group.folderName}
          </span>
          <Badge variant="secondary" className="shrink-0 text-[11px]">
            {badgeText}
          </Badge>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          {group.folderWebViewLink && (
            <a
              href={group.folderWebViewLink}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: 'outline', size: 'xs' })}
            >
              <ExternalLink className="size-3" aria-hidden="true" />
              Открыть папку
            </a>
          )}

          {canDelete && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-testid="attachment-folder-delete"
              aria-label={`Удалить папку ${group.folderName}`}
              title="Удалить папку целиком"
              onClick={() => onRequestDeleteFolder(group)}
              disabled={isDeletingFolder}
              className="text-muted-foreground hover:text-destructive"
            >
              {isDeletingFolder ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="size-3.5" aria-hidden="true" />
              )}
              Удалить папку
            </Button>
          )}
        </div>
      </div>

      {expanded && (
        <ul className="divide-y border-t">
          {group.items.map((item) => (
            <AttachmentRow
              key={item.id}
              item={item}
              displayName={formatFolderSubpath(item, group.folderName)}
              compact={compact}
              canDelete={canDelete}
              isDeleting={deletingId === item.id && isDeletePending}
              onDelete={onDelete}
              nested
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** Список вложений (файлы и папки в облаке, внешние ссылки) с панелью загрузки и добавления ссылки. */
export function AttachmentList({
  projectId,
  attachments,
  taskId,
  inboxItemId,
  canUpload = false,
  canDelete = false,
  compact = false,
  onUploadingChange,
}: AttachmentListProps) {
  const uploadQueue = useUploadQueue(projectId);
  const createLink = useCreateExternalLinkAttachment(projectId);
  const deleteAttachment = useDeleteAttachment(projectId);
  const deleteFolder = useDeleteFolderAttachments(projectId);

  const [showLinkForm, setShowLinkForm] = useState(false);
  const [linkName, setLinkName] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [folderToDelete, setFolderToDelete] = useState<AttachmentFolderGroup | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});

  const onUploadingChangeRef = useRef(onUploadingChange);
  onUploadingChangeRef.current = onUploadingChange;

  useEffect(() => {
    onUploadingChangeRef.current?.(uploadQueue.summary.isUploading);
  }, [uploadQueue.summary.isUploading]);

  useEffect(() => {
    return () => {
      onUploadingChangeRef.current?.(false);
    };
  }, []);

  const { folders, standalone } = useMemo(
    () => groupAttachmentsByFolder(attachments),
    [attachments],
  );

  const handleFilesSelected = (files: readonly QueuedFileInput[]) => {
    if (files.length === 0) return;
    void uploadQueue.enqueueAndUpload(files, {
      ...(taskId ? { taskId } : {}),
      ...(inboxItemId ? { inboxItemId } : {}),
    });
  };

  const resetLinkForm = () => {
    setLinkName('');
    setLinkUrl('');
    setLinkError(null);
    setShowLinkForm(false);
  };

  const handleAddLink = () => {
    const trimmedName = linkName.trim();
    const trimmedUrl = linkUrl.trim();

    if (trimmedName.length === 0) {
      setLinkError('Введите название ссылки');
      return;
    }

    if (trimmedName.length > 255) {
      setLinkError('Название ссылки не должно превышать 255 символов');
      return;
    }

    if (!isValidHttpUrl(trimmedUrl)) {
      setLinkError('Укажите корректную ссылку, начинающуюся с http:// или https://');
      return;
    }

    setLinkError(null);
    createLink.mutate(
      {
        name: trimmedName,
        url: trimmedUrl,
        ...(taskId ? { taskId } : {}),
        ...(inboxItemId ? { inboxItemId } : {}),
      },
      {
        onSuccess: () => {
          resetLinkForm();
        },
      },
    );
  };

  const handleLinkInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleAddLink();
    }
  };

  const handleDelete = (attachmentId: string) => {
    setDeletingId(attachmentId);
    deleteAttachment.mutate(attachmentId, {
      onSettled: () => {
        setDeletingId((current) => (current === attachmentId ? null : current));
      },
    });
  };

  const handleConfirmDeleteFolder = () => {
    if (!folderToDelete) return;
    const targetName = folderToDelete.folderName;
    deleteFolder.mutate(
      {
        folderName: targetName,
        ...(taskId ? { taskId } : {}),
        ...(inboxItemId ? { inboxItemId } : {}),
      },
      {
        onSuccess: () => {
          setFolderToDelete(null);
        },
      },
    );
  };

  const toggleFolder = (folderKey: string) => {
    setExpandedFolders((prev) => ({
      ...prev,
      [folderKey]: !prev[folderKey],
    }));
  };

  return (
    <div data-testid="attachment-list" className={cn('grid', compact ? 'gap-2.5' : 'gap-3')}>
      {canUpload && (
        <div className="grid gap-2">
          <UploadDropzone
            compact
            fileInputTestId="attachment-file-input"
            onFilesSelected={handleFilesSelected}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={showLinkForm ? 'secondary' : 'outline'}
              size={compact ? 'xs' : 'sm'}
              data-testid="attachment-add-link-toggle"
              aria-expanded={showLinkForm}
              onClick={() => {
                setShowLinkForm((prev) => !prev);
                setLinkError(null);
              }}
              disabled={createLink.isPending}
            >
              <Link2 aria-hidden="true" />
              Добавить ссылку
            </Button>
          </div>

          {showLinkForm && (
            <div
              data-testid="attachment-add-link-form"
              className="grid gap-2.5 rounded-lg border bg-muted/30 p-3"
            >
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="grid gap-1">
                  <Label
                    htmlFor={`attachment-link-name-${taskId ?? inboxItemId ?? projectId}`}
                    className="text-xs"
                  >
                    Название
                  </Label>
                  <Input
                    id={`attachment-link-name-${taskId ?? inboxItemId ?? projectId}`}
                    data-testid="attachment-link-name-input"
                    placeholder="Например, Монтаж на Frame.io"
                    maxLength={255}
                    value={linkName}
                    onChange={(event) => {
                      setLinkName(event.target.value);
                      if (linkError) setLinkError(null);
                    }}
                    onKeyDown={handleLinkInputKeyDown}
                    disabled={createLink.isPending}
                  />
                </div>

                <div className="grid gap-1">
                  <Label
                    htmlFor={`attachment-link-url-${taskId ?? inboxItemId ?? projectId}`}
                    className="text-xs"
                  >
                    Ссылка (URL)
                  </Label>
                  <Input
                    id={`attachment-link-url-${taskId ?? inboxItemId ?? projectId}`}
                    data-testid="attachment-link-url-input"
                    type="url"
                    placeholder="https://..."
                    maxLength={1000}
                    value={linkUrl}
                    onChange={(event) => {
                      setLinkUrl(event.target.value);
                      if (linkError) setLinkError(null);
                    }}
                    onKeyDown={handleLinkInputKeyDown}
                    disabled={createLink.isPending}
                  />
                </div>
              </div>

              {linkError && (
                <p data-testid="attachment-link-error" className="text-xs text-destructive">
                  {linkError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={resetLinkForm}
                  disabled={createLink.isPending}
                >
                  Отмена
                </Button>
                <Button
                  type="button"
                  size="xs"
                  data-testid="attachment-link-submit"
                  onClick={handleAddLink}
                  disabled={createLink.isPending}
                >
                  {createLink.isPending ? (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Plus aria-hidden="true" />
                  )}
                  {createLink.isPending ? 'Добавляем…' : 'Прикрепить'}
                </Button>
              </div>
            </div>
          )}

          <UploadProgressPanel
            items={uploadQueue.items}
            summary={uploadQueue.summary}
            onRetry={uploadQueue.retryItem}
            onCancel={uploadQueue.cancelItem}
            onCancelAll={uploadQueue.cancelAll}
            onClearFinished={uploadQueue.clearFinished}
          />
        </div>
      )}

      {attachments.length === 0 ? (
        uploadQueue.items.length === 0 ? (
          <p className="text-xs text-muted-foreground">Вложений пока нет</p>
        ) : null
      ) : (
        <div className={cn('grid', compact ? 'gap-2' : 'gap-2.5')}>
          {folders.map((group) => {
            const folderKey = `${group.folderName}::${group.folderWebViewLink ?? ''}`;
            return (
              <FolderGroupCard
                key={folderKey}
                group={group}
                expanded={Boolean(expandedFolders[folderKey])}
                onToggle={() => toggleFolder(folderKey)}
                compact={compact}
                canDelete={canDelete}
                deletingId={deletingId}
                isDeletePending={deleteAttachment.isPending}
                isDeletingFolder={
                  deleteFolder.isPending && deleteFolder.variables?.folderName === group.folderName
                }
                onDelete={handleDelete}
                onRequestDeleteFolder={setFolderToDelete}
              />
            );
          })}

          {standalone.length > 0 && (
            <ul className={cn('grid', compact ? 'gap-1.5' : 'gap-2')}>
              {standalone.map((item) => (
                <AttachmentRow
                  key={item.id}
                  item={item}
                  compact={compact}
                  canDelete={canDelete}
                  isDeleting={deletingId === item.id && deleteAttachment.isPending}
                  onDelete={handleDelete}
                />
              ))}
            </ul>
          )}
        </div>
      )}

      <Dialog
        open={Boolean(folderToDelete)}
        onOpenChange={(open) => {
          if (!open && !deleteFolder.isPending) {
            setFolderToDelete(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Удалить папку «{folderToDelete?.folderName}»?</DialogTitle>
            <DialogDescription>
              {folderToDelete
                ? `Будут удалены все ${folderToDelete.items.length} ${pluralizeFiles(folderToDelete.items.length)} из «Хлопушки» и с Google Диска. Это действие нельзя отменить.`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setFolderToDelete(null)}
              disabled={deleteFolder.isPending}
            >
              Отмена
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-testid="confirm-delete-folder-button"
              onClick={handleConfirmDeleteFolder}
              disabled={deleteFolder.isPending}
            >
              {deleteFolder.isPending ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 aria-hidden="true" />
              )}
              {deleteFolder.isPending ? 'Удаляем…' : 'Удалить папку'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
