'use client';

import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Paperclip, Trash2 } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import {
  Priority,
  Stage,
  STAGE_LABELS,
  STAGE_ORDER,
  TaskType,
  type AttachmentDto,
  type CreateTaskDto,
  type TaskDto,
  type UpdateTaskDto,
} from '@hlopushka/shared';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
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
import { AttachmentList } from '@/components/materials/attachment-list';
import { toFieldErrors } from '@/features/auth/field-errors';
import { useCreateTask, useDeleteTask, useUpdateTask } from '@/features/board/use-board';
import { useProjectAttachments } from '@/features/materials/use-attachments';
import { useProjectMembers } from '@/features/projects/use-project-members';
import { ApiRequestError } from '@/lib/api-client';

import { PRIORITY_LABELS, TASK_TYPE_LABELS } from './task-card';

export interface TaskDialogProps {
  projectId: string;
  projectDueDate: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: 'create' | 'edit';
  task?: TaskDto | null;
  initialStage?: Stage;
  canManageTasks: boolean;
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

/** Преобразует ISO-дату API в локальное значение для `input[type="datetime-local"]`. */
function toDateTimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Преобразует локальное значение `datetime-local` в строку ISO 8601 (UTC). */
function toIsoDeadline(localValue: string): string | null {
  if (!localValue) return null;
  const date = new Date(localValue);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/** Проверяет, позже ли выбранный срок даты сдачи проекта (`YYYY-MM-DD`). */
function isDeadlineAfterProjectDue(localValue: string, projectDueDate: string | null): boolean {
  if (!localValue || !projectDueDate) return false;
  const iso = toIsoDeadline(localValue);
  if (!iso) return false;
  return iso.slice(0, 10) > projectDueDate;
}

/** Форматирует срок задачи для режима чтения. */
function formatDeadlineDisplay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** Диалог создания, редактирования или просмотра задачи на канбан-доске (FR-011, FR-014). */
export function TaskDialog({
  projectId,
  projectDueDate,
  open,
  onOpenChange,
  mode,
  task,
  initialStage,
  canManageTasks,
}: TaskDialogProps) {
  const [isUploadingAttachments, setIsUploadingAttachments] = useState(false);

  const isReadOnly = !canManageTasks && mode === 'edit' && Boolean(task);
  const canRenderForm = canManageTasks && (mode === 'create' || Boolean(task));
  const formKey = `${mode}-${task?.id ?? 'new'}-${initialStage ?? Stage.TODO}-${canManageTasks ? 'edit' : 'view'}`;

  const attachmentsQuery = useProjectAttachments(
    open && task ? projectId : undefined,
    task ? { taskId: task.id } : undefined,
  );
  const taskAttachments = attachmentsQuery.data ?? [];

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isUploadingAttachments) {
      toast.warning('Дождитесь окончания загрузки файлов или отмените загрузку');
      return;
    }
    if (!nextOpen) {
      setIsUploadingAttachments(false);
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        data-testid={isReadOnly ? 'task-dialog-readonly' : 'task-dialog-editor'}
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
      >
        {open && isReadOnly && task && (
          <TaskReadOnlyContent
            projectId={projectId}
            task={task}
            attachments={taskAttachments}
            isAttachmentsLoading={attachmentsQuery.isLoading}
            onUploadingChange={setIsUploadingAttachments}
          />
        )}
        {open && canRenderForm && (
          <TaskFormContent
            key={formKey}
            projectId={projectId}
            projectDueDate={projectDueDate}
            mode={mode}
            task={task ?? null}
            initialStage={initialStage}
            canManageTasks={canManageTasks}
            attachments={taskAttachments}
            isAttachmentsLoading={attachmentsQuery.isLoading}
            onUploadingChange={setIsUploadingAttachments}
            onClose={() => handleOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Раздел вложений внутри карточки существующей задачи. */
function TaskAttachmentsSection({
  projectId,
  taskId,
  attachments,
  canEdit,
  isLoading,
  onUploadingChange,
}: {
  projectId: string;
  taskId: string;
  attachments: AttachmentDto[];
  canEdit: boolean;
  isLoading: boolean;
  onUploadingChange?: (isUploading: boolean) => void;
}) {
  return (
    <div data-testid="task-attachments-section" className="grid gap-2.5 border-t pt-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Paperclip className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span className="text-xs font-medium text-muted-foreground">Вложения</span>
          {attachments.length > 0 && (
            <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">
              {attachments.length}
            </Badge>
          )}
        </div>
        {isLoading && <span className="text-xs text-muted-foreground">Загрузка…</span>}
      </div>

      <AttachmentList
        projectId={projectId}
        taskId={taskId}
        attachments={attachments}
        canUpload={true}
        canDelete={canEdit}
        compact
        onUploadingChange={onUploadingChange}
      />
    </div>
  );
}

/** Режим только чтения для сотрудника студии (без полей редактирования и кнопок изменения). */
function TaskReadOnlyContent({
  projectId,
  task,
  attachments,
  isAttachmentsLoading,
  onUploadingChange,
}: {
  projectId: string;
  task: TaskDto;
  attachments: AttachmentDto[];
  isAttachmentsLoading: boolean;
  onUploadingChange: (isUploading: boolean) => void;
}) {
  return (
    <>
      <DialogHeader>
        <div className="flex flex-wrap items-center gap-2 pr-6">
          <DialogTitle>{task.title}</DialogTitle>
          {task.isOverdue && <Badge variant="destructive">Просрочена</Badge>}
        </div>
        <DialogDescription>
          Просмотр карточки задачи. Редактировать и удалять задачи может только руководитель студии.
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border bg-muted/30 p-3 text-sm">
          <div>
            <dt className="text-xs text-muted-foreground">Этап</dt>
            <dd className="mt-1">
              <Badge variant="secondary">{STAGE_LABELS[task.stage]}</Badge>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Тип</dt>
            <dd className="mt-1">
              <Badge variant="outline">{TASK_TYPE_LABELS[task.type]}</Badge>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Приоритет</dt>
            <dd className="mt-1">
              <Badge variant="outline">{PRIORITY_LABELS[task.priority]}</Badge>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Исполнитель</dt>
            <dd className="mt-1 font-medium">{task.assignee?.name ?? 'Не назначен'}</dd>
          </div>
          <div className="col-span-2">
            <dt className="text-xs text-muted-foreground">Срок</dt>
            <dd className={task.isOverdue ? 'mt-1 font-medium text-destructive' : 'mt-1'}>
              {task.deadline ? formatDeadlineDisplay(task.deadline) : 'Не задан'}
            </dd>
          </div>
        </dl>

        <div className="grid gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Описание</span>
          {task.description ? (
            <p className="whitespace-pre-wrap rounded-lg border bg-background p-3 text-sm">
              {task.description}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">Без описания</p>
          )}
        </div>

        <TaskAttachmentsSection
          projectId={projectId}
          taskId={task.id}
          attachments={attachments}
          canEdit={false}
          isLoading={isAttachmentsLoading}
          onUploadingChange={onUploadingChange}
        />
      </div>

      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>Закрыть</DialogClose>
      </DialogFooter>
    </>
  );
}

interface TaskFormContentProps {
  projectId: string;
  projectDueDate: string | null;
  mode: 'create' | 'edit';
  task: TaskDto | null;
  initialStage?: Stage;
  canManageTasks: boolean;
  attachments: AttachmentDto[];
  isAttachmentsLoading: boolean;
  onUploadingChange: (isUploading: boolean) => void;
  onClose: () => void;
}

/** Форма создания и редактирования задачи (доступна только руководителю студии). */
function TaskFormContent({
  projectId,
  projectDueDate,
  mode,
  task,
  initialStage,
  canManageTasks,
  attachments,
  isAttachmentsLoading,
  onUploadingChange,
  onClose,
}: TaskFormContentProps) {
  const queryClient = useQueryClient();
  const membersQuery = useProjectMembers(projectId);
  const createTask = useCreateTask(projectId);
  const updateTask = useUpdateTask(projectId);
  const deleteTask = useDeleteTask(projectId);

  const isEdit = mode === 'edit' && Boolean(task);
  const [initialVersion] = useState<number>(() => task?.version ?? 0);

  const [title, setTitle] = useState(isEdit && task ? task.title : '');
  const [type, setType] = useState<TaskType>(isEdit && task ? task.type : TaskType.SHOOTING);
  const [stage, setStage] = useState<Stage>(initialStage ?? Stage.TODO);
  const [priority, setPriority] = useState<Priority>(
    isEdit && task ? task.priority : Priority.MEDIUM,
  );
  const [assigneeId, setAssigneeId] = useState<string>(
    isEdit && task?.assignee ? task.assignee.id : UNASSIGNED_VALUE,
  );
  const [deadline, setDeadline] = useState<string>(
    isEdit && task ? toDateTimeLocalValue(task.deadline) : '',
  );
  const [description, setDescription] = useState<string>(
    isEdit && task?.description ? task.description : '',
  );
  const [touched, setTouched] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const members = useMemo(() => membersQuery.data ?? [], [membersQuery.data]);

  const assigneeLabel = useMemo(() => {
    if (assigneeId === UNASSIGNED_VALUE) return 'Не назначен';
    const found = members.find((member) => member.user.id === assigneeId);
    if (found) return found.user.name;
    if (task?.assignee && task.assignee.id === assigneeId) return task.assignee.name;
    return 'Не назначен';
  }, [assigneeId, members, task]);

  const stageLabel = STAGE_LABELS[stage];

  const trimmedTitle = title.trim();
  const localTitleError =
    touched && trimmedTitle.length === 0
      ? 'Введите название задачи'
      : touched && trimmedTitle.length > 200
        ? 'Название не должно превышать 200 символов'
        : undefined;

  const activeError = isEdit ? updateTask.error : createTask.error;
  const isVersionConflict =
    isEdit &&
    updateTask.error instanceof ApiRequestError &&
    (updateTask.error.status === 409 || updateTask.error.code === 'TASK_VERSION_CONFLICT');

  const { fields, common } = activeError
    ? toFieldErrors(activeError)
    : { fields: {}, common: null };

  const showDeadlineWarning = isDeadlineAfterProjectDue(deadline, projectDueDate);
  const isSaving = createTask.isPending || updateTask.isPending;
  const isBusy = isSaving || deleteTask.isPending;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    if (trimmedTitle.length === 0 || trimmedTitle.length > 200) return;

    const trimmedDescription = description.trim();
    const isoDeadline = toIsoDeadline(deadline);

    if (isEdit && task) {
      const dto: UpdateTaskDto = {
        expectedVersion: initialVersion,
        title: trimmedTitle,
        type,
        priority,
        assigneeId: assigneeId === UNASSIGNED_VALUE ? null : assigneeId,
        deadline: isoDeadline,
        description: trimmedDescription ? trimmedDescription : null,
      };

      updateTask.mutate(
        { taskId: task.id, dto },
        {
          onSuccess: (result) => {
            if (result.warnings.includes('DEADLINE_AFTER_PROJECT_DUE')) {
              toast.warning('Задача сохранена, но её дедлайн позже даты сдачи проекта');
            } else {
              toast.success(`Задача «${result.task.title}» сохранена`);
            }
            onClose();
          },
          onError: (error) => {
            if (
              error instanceof ApiRequestError &&
              (error.status === 409 || error.code === 'TASK_VERSION_CONFLICT')
            ) {
              void queryClient.invalidateQueries({ queryKey: ['projects', projectId] });
            }
          },
        },
      );
      return;
    }

    const dto: CreateTaskDto = {
      title: trimmedTitle,
      type,
      stage,
      priority,
      ...(assigneeId !== UNASSIGNED_VALUE ? { assigneeId } : {}),
      ...(isoDeadline ? { deadline: isoDeadline } : {}),
      ...(trimmedDescription ? { description: trimmedDescription } : {}),
    };

    createTask.mutate(dto, {
      onSuccess: (result) => {
        if (result.warnings.includes('DEADLINE_AFTER_PROJECT_DUE')) {
          toast.warning('Задача сохранена, но её дедлайн позже даты сдачи проекта');
        } else {
          toast.success(`Задача «${result.task.title}» создана`);
        }
        onClose();
      },
    });
  };

  const handleDelete = () => {
    if (!task) return;
    deleteTask.mutate(task.id, {
      onSuccess: () => {
        toast.success(`Задача «${task.title}» удалена`);
        onClose();
      },
      onError: (error) => {
        toast.error(
          error instanceof ApiRequestError ? error.message : 'Не удалось удалить задачу',
        );
      },
    });
  };

  return (
    <>
      <DialogHeader>
        <div className="flex flex-wrap items-center gap-2 pr-6">
          <DialogTitle>{isEdit ? 'Редактирование задачи' : 'Новая задача'}</DialogTitle>
          {isEdit && task && (
            <Badge variant="secondary">{STAGE_LABELS[task.stage]}</Badge>
          )}
          {isEdit && task?.isOverdue && <Badge variant="destructive">Просрочена</Badge>}
        </div>
        <DialogDescription>
          {isEdit
            ? 'Обновите параметры задачи. Для смены этапа перетащите карточку в нужную колонку.'
            : 'Заполните параметры новой задачи для канбан-доски проекта.'}
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleSubmit} noValidate className="grid gap-4">
        {isVersionConflict ? (
          <Alert variant="destructive">
            <AlertDescription>
              Задача была изменена другим пользователем. Данные доски обновлены — закройте окно и
              откройте задачу снова, чтобы внести правки поверх актуальной версии.
            </AlertDescription>
          </Alert>
        ) : common ? (
          <Alert variant="destructive">
            <AlertDescription>{common}</AlertDescription>
          </Alert>
        ) : null}

        <FormField
          id="task-title"
          label="Название"
          placeholder="Например, Съёмка интервью"
          autoFocus={!isEdit}
          maxLength={200}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          error={localTitleError ?? fields.title}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="task-type">Тип задачи</Label>
            <Select
              value={type}
              onValueChange={(nextValue) => {
                if (nextValue) setType(nextValue);
              }}
            >
              <SelectTrigger id="task-type" className="w-full" aria-invalid={Boolean(fields.type)}>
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
            <Label htmlFor="task-priority">Приоритет</Label>
            <Select
              value={priority}
              onValueChange={(nextValue) => {
                if (nextValue) setPriority(nextValue);
              }}
            >
              <SelectTrigger
                id="task-priority"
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

        {!isEdit && (
          <div className="grid gap-1.5">
            <Label htmlFor="task-stage">Начальный этап</Label>
            <Select<Stage>
              value={stage}
              onValueChange={(nextValue) => {
                if (nextValue) setStage(nextValue);
              }}
            >
              <SelectTrigger
                id="task-stage"
                className="w-full"
                aria-invalid={Boolean(fields.stage)}
              >
                <SelectValue>{stageLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {STAGE_ORDER.map((itemStage) => (
                  <SelectItem key={itemStage} value={itemStage}>
                    {STAGE_LABELS[itemStage]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fields.stage && <p className="text-sm text-destructive">{fields.stage}</p>}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="task-assignee">Исполнитель</Label>
            <Select
              value={assigneeId}
              onValueChange={(nextValue) => {
                setAssigneeId(nextValue ?? UNASSIGNED_VALUE);
              }}
            >
              <SelectTrigger
                id="task-assignee"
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
            {membersQuery.error && (
              <p className="text-xs text-muted-foreground">
                Не удалось загрузить список участников проекта.
              </p>
            )}
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="task-deadline">Срок</Label>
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
              id="task-deadline"
              name="deadline"
              type="datetime-local"
              value={deadline}
              onChange={(event) => setDeadline(event.target.value)}
              aria-invalid={Boolean(fields.deadline)}
            />
            {fields.deadline && <p className="text-sm text-destructive">{fields.deadline}</p>}
          </div>
        </div>

        {showDeadlineWarning && (
          <Alert className="border-amber-500/50 bg-amber-50 text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-200">
            <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" />
            <AlertDescription className="text-amber-800 dark:text-amber-200">
              Срок задачи позже даты сдачи проекта — задача всё равно сохранится.
            </AlertDescription>
          </Alert>
        )}

        <div className="grid gap-1.5">
          <Label htmlFor="task-description">Описание</Label>
          <Textarea
            id="task-description"
            name="description"
            placeholder="Подробности задачи, ссылки на материалы, требования"
            rows={3}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            aria-invalid={Boolean(fields.description)}
          />
          {fields.description && (
            <p className="text-sm text-destructive">{fields.description}</p>
          )}
        </div>

        {isEdit && task && (
          <TaskAttachmentsSection
            projectId={projectId}
            taskId={task.id}
            attachments={attachments}
            canEdit={canManageTasks}
            isLoading={isAttachmentsLoading}
            onUploadingChange={onUploadingChange}
          />
        )}

        {isEdit && task && canManageTasks && confirmingDelete && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2">
            <span className="text-sm font-medium text-destructive">Удалить задачу?</span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmingDelete(false)}
                disabled={deleteTask.isPending}
              >
                Отмена
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={handleDelete}
                disabled={deleteTask.isPending}
              >
                {deleteTask.isPending ? 'Удаляем…' : 'Подтвердить'}
              </Button>
            </div>
          </div>
        )}

        <DialogFooter className={isEdit && canManageTasks ? 'sm:justify-between' : undefined}>
          {isEdit && task && canManageTasks ? (
            <Button
              type="button"
              variant="destructive"
              onClick={() => setConfirmingDelete(true)}
              disabled={isBusy || confirmingDelete}
            >
              <Trash2 className="size-4" />
              Удалить
            </Button>
          ) : null}

          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <DialogClose render={<Button type="button" variant="outline" disabled={isBusy} />}>
              Отмена
            </DialogClose>
            <Button type="submit" disabled={isBusy}>
              {isSaving
                ? isEdit
                  ? 'Сохраняем…'
                  : 'Создаём…'
                : isEdit
                  ? 'Сохранить'
                  : 'Создать'}
            </Button>
          </div>
        </DialogFooter>
      </form>
    </>
  );
}
