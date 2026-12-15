'use client';

import {
  ExternalLink,
  FileText,
  Film,
  Image as ImageIcon,
  Link2,
  Loader2,
  Music,
  Paperclip,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';

import { StorageProvider, type AttachmentDto } from '@hlopushka/shared';

import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import {
  formatFileSize,
  getAttachmentKind,
  isValidHttpUrl,
  type AttachmentKind,
} from '@/features/materials/format-file-size';
import {
  useCreateExternalLinkAttachment,
  useDeleteAttachment,
  useUploadAttachment,
} from '@/features/materials/use-attachments';
import { cn } from '@/lib/utils';

export interface AttachmentListProps {
  projectId: string;
  attachments: AttachmentDto[];
  taskId?: string;
  inboxItemId?: string;
  canUpload?: boolean;
  canDelete?: boolean;
  compact?: boolean;
}

const PROVIDER_LABELS: Readonly<Record<StorageProvider, string>> = {
  [StorageProvider.GOOGLE_DRIVE]: 'Google Диск',
  [StorageProvider.LOCAL_DEV]: 'Локальный файл',
  [StorageProvider.EXTERNAL_LINK]: 'Ссылка',
};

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

/** Список вложений (файлы в облаке и внешние ссылки) с панелью загрузки и добавления ссылки. */
export function AttachmentList({
  projectId,
  attachments,
  taskId,
  inboxItemId,
  canUpload = false,
  canDelete = false,
  compact = false,
}: AttachmentListProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const uploadAttachment = useUploadAttachment(projectId);
  const createLink = useCreateExternalLinkAttachment(projectId);
  const deleteAttachment = useDeleteAttachment(projectId);

  const [showLinkForm, setShowLinkForm] = useState(false);
  const [linkName, setLinkName] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    uploadAttachment.mutate(
      {
        file,
        ...(taskId ? { taskId } : {}),
        ...(inboxItemId ? { inboxItemId } : {}),
      },
      {
        onSettled: () => {
          if (fileInputRef.current) {
            fileInputRef.current.value = '';
          }
        },
      },
    );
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

  return (
    <div data-testid="attachment-list" className={cn('grid', compact ? 'gap-2.5' : 'gap-3')}>
      {canUpload && (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              data-testid="attachment-upload-input"
              className="hidden"
              onChange={handleFileChange}
              disabled={uploadAttachment.isPending}
            />
            <Button
              type="button"
              variant="outline"
              size={compact ? 'xs' : 'sm'}
              data-testid="attachment-upload-button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadAttachment.isPending}
            >
              {uploadAttachment.isPending ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <Upload aria-hidden="true" />
              )}
              {uploadAttachment.isPending ? 'Загружаем…' : 'Загрузить файл'}
            </Button>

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
        </div>
      )}

      {attachments.length === 0 ? (
        <p className="text-xs text-muted-foreground">Вложений пока нет</p>
      ) : (
        <ul className={cn('grid', compact ? 'gap-1.5' : 'gap-2')}>
          {attachments.map((item) => {
            const isDeleting = deletingId === item.id && deleteAttachment.isPending;
            const sourceLabel = PROVIDER_LABELS[item.provider];
            const sizeLabel = item.sizeBytes > 0 ? formatFileSize(item.sizeBytes) : null;

            return (
              <li
                key={item.id}
                data-testid={`attachment-item-${item.id}`}
                className={cn(
                  'flex items-center justify-between gap-2 rounded-lg border bg-background transition-colors hover:bg-muted/30',
                  compact ? 'px-2.5 py-1.5' : 'px-3 py-2',
                )}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={cn(
                      'flex shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground',
                      compact ? 'size-7' : 'size-8',
                    )}
                  >
                    <AttachmentKindIcon
                      mimeType={item.mimeType}
                      provider={item.provider}
                      className={compact ? 'size-3.5' : 'size-4'}
                    />
                  </span>

                  <div className="min-w-0">
                    <a
                      href={item.webViewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block truncate text-sm font-medium text-foreground underline-offset-2 hover:underline"
                      title={item.name}
                    >
                      {item.name}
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
                    aria-label={`Открыть ${item.name}`}
                    title="Открыть в новой вкладке"
                    className={buttonVariants({
                      variant: 'ghost',
                      size: compact ? 'icon-xs' : 'icon-sm',
                    })}
                  >
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                  </a>

                  {canDelete && (
                    <Button
                      type="button"
                      variant="ghost"
                      size={compact ? 'icon-xs' : 'icon-sm'}
                      data-testid={`attachment-delete-${item.id}`}
                      aria-label={`Удалить ${item.name}`}
                      title="Удалить вложение"
                      onClick={() => handleDelete(item.id)}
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
          })}
        </ul>
      )}
    </div>
  );
}
