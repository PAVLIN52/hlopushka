'use client';

import { STAGE_ORDER, type BoardDto, type Stage, type TaskDto } from '@hlopushka/shared';

import { KanbanColumn } from './kanban-column';

/** Пропсы канбан-доски проекта. */
export interface KanbanBoardProps {
  board: BoardDto;
  canManageTasks: boolean;
  onCreateTask?: (stage: Stage) => void;
  onSelectTask: (task: TaskDto) => void;
}

/** Горизонтальная канбан-доска с шестью этапами в фиксированном порядке `STAGE_ORDER`. */
export function KanbanBoard({
  board,
  canManageTasks,
  onCreateTask,
  onSelectTask,
}: KanbanBoardProps) {
  const tasksByStage = new Map<Stage, TaskDto[]>(
    board.columns.map((column) => [column.stage, column.tasks]),
  );

  return (
    <div className="overflow-x-auto pb-4" aria-label="Канбан-доска проекта">
      <div className="flex min-w-max items-start gap-4">
        {STAGE_ORDER.map((stage) => (
          <KanbanColumn
            key={stage}
            stage={stage}
            tasks={tasksByStage.get(stage) ?? []}
            canManageTasks={canManageTasks}
            onCreateTask={onCreateTask}
            onSelectTask={onSelectTask}
          />
        ))}
      </div>
    </div>
  );
}
