'use client';

import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { CalendarClock, User } from 'lucide-react';
import type { ButtonHTMLAttributes, CSSProperties, Ref } from 'react';

import { Priority, TaskType, type TaskDto } from '@hlopushka/shared';

import { Badge } from '@/components/ui/badge';

import { cn } from '@/lib/utils';

/** Русские названия типов задач для бейджей и форм. */
export const TASK_TYPE_LABELS: Readonly<Record<TaskType, string>> = {
  [TaskType.SHOOTING]: 'Съёмка',
  [TaskType.EDITING]: 'Монтаж',
  [TaskType.COLOR]: 'Цвет',
  [TaskType.SOUND]: 'Звук',
  [TaskType.GRAPHICS]: 'Графика',
  [TaskType.OTHER]: 'Прочее',
};

/** Русские названия приоритетов задач для бейджей и форм. */
export const PRIORITY_LABELS: Readonly<Record<Priority, string>> = {
  [Priority.LOW]: 'Низкий',
  [Priority.MEDIUM]: 'Средний',
  [Priority.HIGH]: 'Высокий',
  [Priority.CRITICAL]: 'Критический',
};

const PRIORITY_BADGE_STYLES: Readonly<
  Record<Priority, { variant: 'outline' | 'secondary' | 'destructive'; className?: string }>
> = {
  [Priority.LOW]: { variant: 'outline', className: 'text-muted-foreground' },
  [Priority.MEDIUM]: { variant: 'secondary' },
  [Priority.HIGH]: {
    variant: 'outline',
    className:
      'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/15 dark:text-amber-300',
  },
  [Priority.CRITICAL]: { variant: 'destructive' },
};

const DEADLINE_FORMATTER = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

function formatDeadline(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return DEADLINE_FORMATTER.format(date);
}

/** Пропсы карточки задачи на канбан-доске. */
export interface TaskCardProps {
  task: TaskDto;
  onSelect: (task: TaskDto) => void;
  canDrag?: boolean;
  isOverlay?: boolean;
}

interface TaskCardViewProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onSelect'> {
  ref?: Ref<HTMLButtonElement>;
  task: TaskDto;
  onSelect: (task: TaskDto) => void;
  isOverlay?: boolean;
}

function TaskCardView({
  ref,
  task,
  onSelect,
  isOverlay = false,
  className,
  ...rest
}: TaskCardViewProps) {
  const priorityStyle = PRIORITY_BADGE_STYLES[task.priority];

  return (
    <button
      ref={ref}
      type="button"
      data-testid={isOverlay ? `task-card-overlay-${task.id}` : `task-card-${task.id}`}
      data-stage={task.stage}
      onClick={() => onSelect(task)}
      className={cn(
        'group w-full cursor-pointer rounded-xl border bg-card p-3 text-left text-card-foreground shadow-xs transition-all hover:border-foreground/25 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        task.isOverdue && 'border-destructive ring-1 ring-destructive/40 hover:border-destructive',
        className,
      )}
      {...rest}
    >
      <span className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline">{TASK_TYPE_LABELS[task.type]}</Badge>
        <Badge variant={priorityStyle.variant} className={priorityStyle.className}>
          {PRIORITY_LABELS[task.priority]}
        </Badge>
        {task.isOverdue ? <Badge variant="destructive">Просрочена</Badge> : null}
      </span>

      <span className="mt-2 block line-clamp-2 text-sm font-medium leading-snug text-card-foreground">
        {task.title}
      </span>

      <span className="mt-3 flex flex-col gap-1.5 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <User className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{task.assignee?.name ?? 'Без исполнителя'}</span>
        </span>

        {task.deadline ? (
          <span
            className={cn(
              'flex items-center gap-1.5',
              task.isOverdue && 'font-medium text-destructive',
            )}
          >
            <CalendarClock className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{formatDeadline(task.deadline)}</span>
          </span>
        ) : null}
      </span>
    </button>
  );
}

function SortableTaskCard({
  task,
  onSelect,
  canDrag,
}: {
  task: TaskDto;
  onSelect: (task: TaskDto) => void;
  canDrag: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    disabled: !canDrag,
    data: { type: 'task', task },
  });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <TaskCardView
      ref={setNodeRef}
      task={task}
      onSelect={onSelect}
      style={style}
      className={cn(
        canDrag && 'touch-none cursor-grab active:cursor-grabbing',
        isDragging && 'opacity-40',
      )}
      {...(canDrag ? attributes : {})}
      {...(canDrag ? listeners : {})}
    />
  );
}

/** Карточка задачи: отображает название, тип, приоритет, исполнителя, срок, просрочку и поддерживает drag-and-drop. */
export function TaskCard({
  task,
  onSelect,
  canDrag = true,
  isOverlay = false,
}: TaskCardProps) {
  if (isOverlay) {
    return (
      <TaskCardView
        task={task}
        onSelect={onSelect}
        isOverlay
        className="cursor-grabbing shadow-lg ring-2 ring-primary/30"
      />
    );
  }

  return <SortableTaskCard task={task} onSelect={onSelect} canDrag={canDrag} />;
}
