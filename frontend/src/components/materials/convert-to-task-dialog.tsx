'use client';

import { Paperclip } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';

import {
  Priority,
  TaskType,
  type ConvertInboxItemToTaskDto,
  type InboxItemDto,
  type ProjectMemberDto,
} from '@hlopushka/shared';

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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';

import { FormField } from '@/components/auth/form-field';
import { PRIORITY_LABELS, TASK_TYPE_LABELS } from '@/components/kanban/task-card';
import { toFieldErrors } from '@/features/auth/field-errors';
import { useConvertInboxItemToTask } from '@/features/materials/use-inbox';

export interface ConvertToTaskDialogProps {
  projectId: string;
  item: InboxItemDto | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  members: ProjectMemberDto[];
}

const UNASSIGNED_VALUE = '__unassigned__';

const TASK_TYPE_ORDER: readonly TaskType[] = [
  TaskType.SHOOTING,
  TaskType.EDITING,
  TaskType.COLOR,
  TaskType.SOUND,
  TaskType.GRAPHICS,
  TaskType.OTHER,
];

const PRIORITY_ORDER: readonly Priority[] = [
  Priority.LOW,
  Priority.MEDIUM,
  Priority.HIGH,
  Priority.CRITICAL,
];

/** Преобразует локальное значение `datetime-local` в строку ISO 8601 (UTC). */
function toIsoDeadline(localValue: string): string | undefined {
  if (!localValue) return undefined;
  const date = new Date(localValue);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

/** Собирает предзаполненное описание задачи из полей материала. */
function buildInitialDescription(item: InboxItemDto): string {
  return [item.summary?.trim(), item.rawText?.trim()].filter(Boolean).join('\n\n');
}

/** Диалог конвертации материала «Пачки» в задачу на канбан-доске в один клик. */
export function ConvertToTaskDialog({
  projectId,
  item,
  open,
  onOpenChange,
  members,
}: ConvertToTaskDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="convert-to-task-dialog"
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
      >
        {open && item && (
          <ConvertToTaskFormContent
            key={item.id}
            projectId={projectId}
            item={item}
            members={members}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface ConvertToTaskFormContentProps {
  projectId: string;
  item: InboxItemDto;
  members: ProjectMemberDto[];
  onClose: () => void;
}

function ConvertToTaskFormContent({
  projectId,
  item,
  members,
  onClose,
}: ConvertToTaskFormContentProps) {
  const convertToTask = useConvertInboxItemToTask(projectId);

  const [title, setTitle] = useState(item.title);
  const [description, setDescription] = useState(() => buildInitialDescription(item));
  const [type, setType] = useState<TaskType>(TaskType.OTHER);
  const [priority, setPriority] = useState<Priority>(Priority.MEDIUM);
  const [assigneeId, setAssigneeId] = useState<string>(UNASSIGNED_VALUE);
  const [deadline, setDeadline] = useState('');
  const [touched, setTouched] = useState(false);

  const assigneeLabel = useMemo(() => {
    if (assigneeId === UNASSIGNED_VALUE) return 'Не назначен';
    const found = members.find((member) => member.user.id === assigneeId);
    return found ? found.user.name : 'Не назначен';
  }, [assigneeId, members]);

  const trimmedTitle = title.trim();
  const localTitleError =
    touched && trimmedTitle.length === 0
      ? 'Введите название задачи'
      : touched && trimmedTitle.length > 200
        ? 'Название не должно превышать 200 символов'
        : undefined;

  const { fields, common } = convertToTask.error
    ? toFieldErrors(convertToTask.error)
    : { fields: {}, common: null };

  const attachmentsCount = item.attachments.length;
  const isBusy = convertToTask.isPending;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);

    if (trimmedTitle.length === 0 || trimmedTitle.length > 200) return;

    const trimmedDescription = description.trim();
    const isoDeadline = toIsoDeadline(deadline);

    const dto: ConvertInboxItemToTaskDto = {
      title: trimmedTitle,
      type,
      priority,
      ...(trimmedDescription ? { description: trimmedDescription } : {}),
      ...(assigneeId !== UNASSIGNED_VALUE ? { assigneeId } : {}),
      ...(isoDeadline ? { deadline: isoDeadline } : {}),
    };

    convertToTask.mutate(
      { itemId: item.id, dto },
      {
        onSuccess: () => {
          onClose();
        },
      },
    );
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Создать задачу из материала</DialogTitle>
        <DialogDescription>
          Задача появится на канбан-доске в колонке «Сделать», а материал перейдёт в статус «В
          задаче».
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit} noValidate className="grid gap-4">
        {common && (
          <Alert variant="destructive">
            <AlertDescription>{common}</AlertDescription>
          </Alert>
        )}

        {attachmentsCount > 0 && (
          <Alert
            data-testid="convert-task-attachments-notice"
            className="border-primary/25 bg-primary/5"
          >
            <Paperclip className="size-4 text-primary" aria-hidden="true" />
            <AlertDescription>
              Вложения ({attachmentsCount}) будут привязаны к задаче
            </AlertDescription>
          </Alert>
        )}

        <FormField
          id="convert-task-title"
          data-testid="convert-task-title-input"
          label="Название задачи"
          placeholder="Название задачи на доске"
          autoFocus
          maxLength={200}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          error={localTitleError ?? fields.title}
          disabled={isBusy}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="convert-task-type">Тип задачи</Label>
            <Select
              value={type}
              onValueChange={(nextValue) => {
                if (nextValue) setType(nextValue);
              }}
            >
              <SelectTrigger
                id="convert-task-type"
                className="w-full"
                aria-invalid={Boolean(fields.type)}
              >
                <SelectValue>{TASK_TYPE_LABELS[type]}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {TASK_TYPE_ORDER.map((itemType) => (
                  <SelectItem key={itemType} value={itemType}>
                    {TASK_TYPE_LABELS[itemType]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fields.type && <p className="text-sm text-destructive">{fields.type}</p>}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="convert-task-priority">Приоритет</Label>
            <Select
              value={priority}
              onValueChange={(nextValue) => {
                if (nextValue) setPriority(nextValue);
              }}
            >
              <SelectTrigger
                id="convert-task-priority"
                className="w-full"
                aria-invalid={Boolean(fields.priority)}
              >
                <SelectValue>{PRIORITY_LABELS[priority]}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {PRIORITY_ORDER.map((itemPriority) => (
                  <SelectItem key={itemPriority} value={itemPriority}>
                    {PRIORITY_LABELS[itemPriority]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fields.priority && <p className="text-sm text-destructive">{fields.priority}</p>}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="convert-task-assignee">Исполнитель</Label>
            <Select
              value={assigneeId}
              onValueChange={(nextValue) => {
                setAssigneeId(nextValue ?? UNASSIGNED_VALUE);
              }}
            >
              <SelectTrigger
                id="convert-task-assignee"
                className="w-full"
                aria-invalid={Boolean(fields.assigneeId)}
              >
                <SelectValue>{assigneeLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={UNASSIGNED_VALUE}>Не назначен</SelectItem>
                {members.map((member) => (
                  <SelectItem key={member.user.id} value={member.user.id}>
                    <span className="font-medium">{member.user.name}</span>
                    <span className="text-muted-foreground">{member.user.email}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fields.assigneeId && (
              <p className="text-sm text-destructive">{fields.assigneeId}</p>
            )}
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="convert-task-deadline">Дедлайн</Label>
              {deadline && (
                <button
                  type="button"
                  onClick={() => setDeadline('')}
                  className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  Очистить
                </button>
              )}
            </div>
            <Input
              id="convert-task-deadline"
              name="deadline"
              type="datetime-local"
              value={deadline}
              onChange={(event) => setDeadline(event.target.value)}
              aria-invalid={Boolean(fields.deadline)}
              disabled={isBusy}
            />
            {fields.deadline && <p className="text-sm text-destructive">{fields.deadline}</p>}
          </div>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="convert-task-description">Описание</Label>
          <Textarea
            id="convert-task-description"
            name="description"
            data-testid="convert-task-description-input"
            placeholder="Описание задачи"
            rows={4}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            aria-invalid={Boolean(fields.description)}
            disabled={isBusy}
          />
          {fields.description && (
            <p className="text-sm text-destructive">{fields.description}</p>
          )}
        </div>

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" disabled={isBusy} />}>
            Отмена
          </DialogClose>
          <Button type="submit" data-testid="convert-to-task-submit" disabled={isBusy}>
            {isBusy ? 'Создаём задачу…' : 'Создать задачу'}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
