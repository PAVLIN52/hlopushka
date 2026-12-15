'use client';

import { Paperclip, Upload, X } from 'lucide-react';
import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';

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
import { Textarea } from '@/components/ui/textarea';

import { FormField } from '@/components/auth/form-field';
import { toFieldErrors } from '@/features/auth/field-errors';
import { formatFileSize, isValidHttpUrl } from '@/features/materials/format-file-size';
import { useUploadAttachment } from '@/features/materials/use-attachments';
import { useCreateInboxItem } from '@/features/materials/use-inbox';

export interface CreateMaterialDialogProps {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Диалог добавления нового материала в «Пачку» проекта (заметка, ссылка и/или файл). */
export function CreateMaterialDialog({ projectId, open, onOpenChange }: CreateMaterialDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="create-material-dialog"
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
      >
        {open && (
          <CreateMaterialFormContent
            projectId={projectId}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface CreateMaterialFormContentProps {
  projectId: string;
  onClose: () => void;
}

function CreateMaterialFormContent({ projectId, onClose }: CreateMaterialFormContentProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const createInboxItem = useCreateInboxItem(projectId);
  const uploadAttachment = useUploadAttachment(projectId);

  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [rawText, setRawText] = useState('');
  const [sender, setSender] = useState('');
  const [externalUrl, setExternalUrl] = useState('');
  const [externalLinkName, setExternalLinkName] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);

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

  const isBusy = createInboxItem.isPending || uploadAttachment.isPending;

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setSelectedFile(file);
  };

  const handleClearFile = () => {
    setSelectedFile(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);

    if (trimmedTitle.length === 0 || trimmedTitle.length > 200) return;
    if (trimmedUrl.length > 0 && !isValidHttpUrl(trimmedUrl)) return;

    const trimmedSummary = summary.trim();
    const trimmedRawText = rawText.trim();
    const trimmedSender = sender.trim();
    const trimmedLinkName = externalLinkName.trim();

    const dto: CreateInboxItemDto = {
      title: trimmedTitle,
      ...(trimmedSummary ? { summary: trimmedSummary } : {}),
      ...(trimmedRawText ? { rawText: trimmedRawText } : {}),
      ...(trimmedSender ? { sender: trimmedSender } : {}),
      ...(trimmedUrl ? { externalUrl: trimmedUrl } : {}),
      ...(trimmedUrl && trimmedLinkName ? { externalLinkName: trimmedLinkName } : {}),
    };

    try {
      const created = await createInboxItem.mutateAsync(dto);

      if (selectedFile) {
        try {
          await uploadAttachment.mutateAsync({
            file: selectedFile,
            inboxItemId: created.id,
          });
        } catch {
          // Уведомление об ошибке загрузки уже показано хуком; материал создан, закрываем диалог.
        }
      }

      onClose();
    } catch {
      // Ошибка создания материала отображается через state мутации и toast в хуке.
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Новый материал в «Пачку»</DialogTitle>
        <DialogDescription>
          Сохраните правки клиента, референс, ссылку или файл — позже материал можно перевести в
          задачу на доске в один клик.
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
          disabled={isBusy}
        />

        <FormField
          id="material-summary"
          data-testid="material-summary-input"
          label="Краткая суть"
          placeholder="Короткое резюме для списка материалов"
          maxLength={1000}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          error={fields.summary}
          disabled={isBusy}
        />

        <div className="grid gap-1.5">
          <Label htmlFor="material-raw-text">Подробный текст / комментарий</Label>
          <Textarea
            id="material-raw-text"
            name="rawText"
            data-testid="material-raw-text-input"
            placeholder="Полный текст сообщения, таймкоды, заметки со съёмки"
            rows={3}
            maxLength={10000}
            value={rawText}
            onChange={(event) => setRawText(event.target.value)}
            aria-invalid={Boolean(fields.rawText)}
            disabled={isBusy}
          />
          {fields.rawText && <p className="text-sm text-destructive">{fields.rawText}</p>}
        </div>

        <FormField
          id="material-sender"
          data-testid="material-sender-input"
          label="Отправитель / источник"
          placeholder="Например, Алексей (клиент) или Telegram-чат"
          maxLength={200}
          value={sender}
          onChange={(event) => setSender(event.target.value)}
          error={fields.sender}
          disabled={isBusy}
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
              disabled={isBusy}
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
              disabled={isBusy}
            />
          </div>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="material-file">Прикрепить файл (опционально)</Label>
          <input
            ref={fileInputRef}
            id="material-file"
            type="file"
            data-testid="material-file-input"
            className="hidden"
            onChange={handleFileChange}
            disabled={isBusy}
          />

          {selectedFile ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border bg-background px-3 py-2 text-sm">
              <div className="flex min-w-0 items-center gap-2">
                <Paperclip className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="truncate font-medium">{selectedFile.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatFileSize(selectedFile.size)}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Убрать выбранный файл"
                onClick={handleClearFile}
                disabled={isBusy}
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          ) : (
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={isBusy}
              >
                <Upload aria-hidden="true" />
                Выбрать файл
              </Button>
            </div>
          )}
        </div>

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" disabled={isBusy} />}>
            Отмена
          </DialogClose>
          <Button type="submit" data-testid="create-material-submit" disabled={isBusy}>
            {uploadAttachment.isPending
              ? 'Загружаем файл…'
              : createInboxItem.isPending
                ? 'Сохраняем…'
                : 'Добавить материал'}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
