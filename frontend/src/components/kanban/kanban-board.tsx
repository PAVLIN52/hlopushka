'use client';

import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useRef, useState } from 'react';

import { Stage, STAGE_ORDER, type BoardDto, type TaskDto } from '@hlopushka/shared';

import type { MoveTaskInput } from '@/features/board/use-move-task';

import { KanbanColumn } from './kanban-column';
import { TaskCard } from './task-card';

/** Пропсы канбан-доски проекта. */
export interface KanbanBoardProps {
  board: BoardDto;
  canManageTasks: boolean;
  canMoveTasks?: boolean;
  onCreateTask?: (stage: Stage) => void;
  onSelectTask: (task: TaskDto) => void;
  onMoveTask?: (input: MoveTaskInput) => void;
}

interface TaskLocation {
  stage: Stage;
  index: number;
  task: TaskDto;
}

const STAGE_SET = new Set<string>(STAGE_ORDER);

function isStageId(id: UniqueIdentifier): id is Stage {
  return typeof id === 'string' && STAGE_SET.has(id);
}

function buildColumnsRecord(board: BoardDto): Record<Stage, TaskDto[]> {
  const byStage = new Map<Stage, TaskDto[]>(
    board.columns.map((column) => [column.stage, [...column.tasks]]),
  );

  return {
    [Stage.PREPRODUCTION]: byStage.get(Stage.PREPRODUCTION) ?? [],
    [Stage.SHOOTING]: byStage.get(Stage.SHOOTING) ?? [],
    [Stage.EDITING]: byStage.get(Stage.EDITING) ?? [],
    [Stage.COLOR]: byStage.get(Stage.COLOR) ?? [],
    [Stage.SOUND]: byStage.get(Stage.SOUND) ?? [],
    [Stage.DELIVERY]: byStage.get(Stage.DELIVERY) ?? [],
  };
}

function findTaskLocation(columns: Record<Stage, TaskDto[]>, taskId: string): TaskLocation | null {
  for (const stage of STAGE_ORDER) {
    const tasks = columns[stage];
    const index = tasks.findIndex((task) => task.id === taskId);
    if (index !== -1) {
      return { stage, index, task: tasks[index] };
    }
  }
  return null;
}

/** Горизонтальная канбан-доска с шестью этапами в фиксированном порядке `STAGE_ORDER` и drag-and-drop. */
export function KanbanBoard({
  board,
  canManageTasks,
  canMoveTasks,
  onCreateTask,
  onSelectTask,
  onMoveTask,
}: KanbanBoardProps) {
  const [activeTask, setActiveTask] = useState<TaskDto | null>(null);
  const [draftColumns, setDraftColumns] = useState<Record<Stage, TaskDto[]> | null>(null);
  const draftColumnsRef = useRef<Record<Stage, TaskDto[]> | null>(null);
  const originRef = useRef<TaskLocation | null>(null);

  const draggingEnabled = (canMoveTasks ?? true) && Boolean(onMoveTask);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const resetDragState = () => {
    originRef.current = null;
    draftColumnsRef.current = null;
    setActiveTask(null);
    setDraftColumns(null);
  };

  const handleDragStart = (event: DragStartEvent) => {
    if (!draggingEnabled) return;
    const taskId = String(event.active.id);
    const initialColumns = buildColumnsRecord(board);
    const location = findTaskLocation(initialColumns, taskId);
    if (!location) return;

    originRef.current = location;
    draftColumnsRef.current = initialColumns;
    setDraftColumns(initialColumns);
    setActiveTask(location.task);
  };

  const handleDragOver = (event: DragOverEvent) => {
    const { active, over } = event;
    if (!over) return;

    const current = draftColumnsRef.current;
    if (!current) return;

    const activeId = String(active.id);
    const overId = String(over.id);
    if (activeId === overId) return;

    const activeLoc = findTaskLocation(current, activeId);
    if (!activeLoc) return;

    let overStage: Stage;
    let insertIndex: number;

    if (isStageId(over.id)) {
      overStage = over.id;
      insertIndex = current[overStage].length;
    } else {
      const overLoc = findTaskLocation(current, overId);
      if (!overLoc) return;
      overStage = overLoc.stage;

      const isBelowOverItem =
        Boolean(active.rect.current.translated) &&
        active.rect.current.translated!.top > over.rect.top + over.rect.height / 2;
      insertIndex = overLoc.index + (isBelowOverItem ? 1 : 0);
    }

    if (activeLoc.stage === overStage) return;

    const nextSource = current[activeLoc.stage].filter((task) => task.id !== activeId);
    const nextTarget = [...current[overStage]];
    const clampedIndex = Math.max(0, Math.min(insertIndex, nextTarget.length));
    nextTarget.splice(clampedIndex, 0, { ...activeLoc.task, stage: overStage });

    const nextColumns: Record<Stage, TaskDto[]> = {
      ...current,
      [activeLoc.stage]: nextSource,
      [overStage]: nextTarget,
    };

    draftColumnsRef.current = nextColumns;
    setDraftColumns(nextColumns);
  };

  const handleDragCancel = () => {
    resetDragState();
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const origin = originRef.current;
    const currentDraft = draftColumnsRef.current;
    resetDragState();

    const { active, over } = event;
    if (!draggingEnabled || !over || !origin || !onMoveTask) return;

    const columns = currentDraft ?? buildColumnsRecord(board);
    const activeId = String(active.id);
    const overId = String(over.id);
    const activeLoc = findTaskLocation(columns, activeId);
    if (!activeLoc) return;

    let targetStage: Stage;
    let targetTasks: TaskDto[];

    if (isStageId(over.id)) {
      targetStage = over.id;
      targetTasks =
        activeLoc.stage === targetStage
          ? [...columns[targetStage].filter((task) => task.id !== activeId), activeLoc.task]
          : [...columns[targetStage], activeLoc.task];
    } else {
      const overLoc = findTaskLocation(columns, overId);
      if (!overLoc) return;
      targetStage = overLoc.stage;

      if (activeLoc.stage === targetStage) {
        targetTasks =
          activeLoc.index !== overLoc.index
            ? arrayMove(columns[targetStage], activeLoc.index, overLoc.index)
            : columns[targetStage];
      } else {
        const isBelowOverItem =
          Boolean(active.rect.current.translated) &&
          active.rect.current.translated!.top > over.rect.top + over.rect.height / 2;
        const insertIndex = Math.max(
          0,
          Math.min(overLoc.index + (isBelowOverItem ? 1 : 0), columns[targetStage].length),
        );
        const next = [...columns[targetStage]];
        next.splice(insertIndex, 0, activeLoc.task);
        targetTasks = next;
      }
    }

    const finalIndex = targetTasks.findIndex((task) => task.id === origin.task.id);
    if (finalIndex === -1) return;

    if (targetStage === origin.stage && finalIndex === origin.index) {
      return;
    }

    const siblings = targetTasks.filter((task) => task.id !== origin.task.id);
    const afterId = finalIndex > 0 ? siblings[finalIndex - 1]?.id : undefined;
    const beforeId = finalIndex < siblings.length ? siblings[finalIndex]?.id : undefined;

    onMoveTask({
      taskId: origin.task.id,
      expectedVersion: origin.task.version,
      toStage: targetStage,
      ...(afterId ? { afterId } : {}),
      ...(beforeId ? { beforeId } : {}),
    });
  };

  const displayColumns = draftColumns ?? buildColumnsRecord(board);

  return (
    <DndContext
      id="kanban-board-dnd"
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragCancel={handleDragCancel}
      onDragEnd={handleDragEnd}
    >
      <div className="overflow-x-auto pb-4" aria-label="Канбан-доска проекта">
        <div className="flex min-w-max items-start gap-4">
          {STAGE_ORDER.map((stage) => (
            <KanbanColumn
              key={stage}
              stage={stage}
              tasks={displayColumns[stage]}
              canManageTasks={canManageTasks}
              canMoveTasks={draggingEnabled}
              onCreateTask={onCreateTask}
              onSelectTask={onSelectTask}
            />
          ))}
        </div>
      </div>

      <DragOverlay>
        {activeTask ? <TaskCard task={activeTask} onSelect={onSelectTask} isOverlay /> : null}
      </DragOverlay>
    </DndContext>
  );
}
