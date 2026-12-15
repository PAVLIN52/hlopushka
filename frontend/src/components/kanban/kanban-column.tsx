'use client';

import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { Plus } from 'lucide-react';

import { Stage, STAGE_LABELS, type TaskDto } from '@hlopushka/shared';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

import { cn } from '@/lib/utils';

import { TaskCard } from './task-card';

/** Пропсы колонки одного этапа на канбан-доске. */
export interface KanbanColumnProps {
  stage: Stage;
  tasks: TaskDto[];
  canManageTasks: boolean;
  canMoveTasks?: boolean;
  onCreateTask?: (stage: Stage) => void;
  onSelectTask: (task: TaskDto) => void;
}

const STAGE_ACCENT_DOT: Readonly<Record<Stage, string>> = {
  [Stage.TODO]: 'bg-slate-400 dark:bg-slate-500',
  [Stage.IN_PROGRESS]: 'bg-blue-500 dark:bg-blue-400',
  [Stage.DONE]: 'bg-emerald-500 dark:bg-emerald-400',
  [Stage.REVISIONS]: 'bg-amber-500 dark:bg-amber-400',
};

/** Колонка канбан-доски для одного этапа производства с поддержкой drop-зоны и сортировки карточек. */
export function KanbanColumn({
  stage,
  tasks,
  canManageTasks,
  canMoveTasks = true,
  onCreateTask,
  onSelectTask,
}: KanbanColumnProps) {
  const stageLabel = STAGE_LABELS[stage];
  const { setNodeRef, isOver } = useDroppable({
    id: stage,
    data: { type: 'column', stage },
  });
  const taskIds = tasks.map((task) => task.id);

  return (
    <section
      data-testid={`kanban-column-${stage}`}
      aria-label={stageLabel}
      className={cn(
        'flex min-w-0 flex-col rounded-xl border bg-muted/40 transition-colors',
        isOver && 'bg-muted/70 ring-2 ring-primary/40',
      )}
    >
      <header className="flex items-center justify-between gap-2 border-b px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn('size-2 shrink-0 rounded-full', STAGE_ACCENT_DOT[stage])}
            aria-hidden="true"
          />
          <h2 className="truncate text-sm font-semibold text-foreground">{stageLabel}</h2>
          <Badge variant="secondary">{tasks.length}</Badge>
        </div>

        {canManageTasks && onCreateTask ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            data-testid={`create-task-column-${stage}`}
            aria-label={`Добавить задачу в «${stageLabel}»`}
            onClick={() => onCreateTask(stage)}
          >
            <Plus />
          </Button>
        ) : null}
      </header>

      <div ref={setNodeRef} className="flex min-h-28 flex-1 flex-col gap-2.5 p-2.5">
        <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
          {tasks.length === 0 ? (
            <div className="flex min-h-24 flex-col items-center justify-center rounded-lg border border-dashed border-border/80 px-3 py-5 text-center">
              <p className="text-xs font-medium text-muted-foreground">Пока нет задач</p>
              <p className="mt-1 text-xs text-muted-foreground/80">
                {canManageTasks
                  ? 'Нажмите +, чтобы создать задачу'
                  : 'В этом этапе пока нет карточек'}
              </p>
            </div>
          ) : (
            tasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                onSelect={onSelectTask}
                canDrag={canMoveTasks}
              />
            ))
          )}
        </SortableContext>
      </div>
    </section>
  );
}
