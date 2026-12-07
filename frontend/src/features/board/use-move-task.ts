'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  Stage,
  STAGE_LABELS,
  STAGE_ORDER,
  type BoardColumnDto,
  type BoardDto,
  type TaskDto,
} from '@hlopushka/shared';

import { ApiRequestError } from '@/lib/api-client';

import { boardApi, type MoveTaskDto, type TaskMoveResponse } from './api';
import { boardKey } from './use-board';

/** Входные данные мутации перемещения задачи на канбан-доске. */
export interface MoveTaskInput extends MoveTaskDto {
  taskId: string;
}

interface MoveTaskContext {
  previousBoard?: BoardDto;
}

const STAGE_SET = new Set<string>(STAGE_ORDER);

function isStage(value: unknown): value is Stage {
  return typeof value === 'string' && STAGE_SET.has(value);
}

function extractAllowedStages(value: unknown): Stage[] {
  if (typeof value !== 'object' || value === null || !('allowed' in value)) {
    return [];
  }
  const { allowed } = value as { allowed?: unknown };
  if (!Array.isArray(allowed)) {
    return [];
  }
  return allowed.filter(isStage);
}

function compareRank(a: TaskDto, b: TaskDto): number {
  return a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0;
}

function recomputeOverdue(columns: BoardColumnDto[]): string[] {
  const overdueTasks: { id: string; deadlineMs: number }[] = [];

  for (const column of columns) {
    for (const task of column.tasks) {
      if (!task.isOverdue || task.stage === Stage.DELIVERY || !task.deadline) continue;
      const deadlineMs = new Date(task.deadline).getTime();
      if (Number.isNaN(deadlineMs)) continue;
      overdueTasks.push({ id: task.id, deadlineMs });
    }
  }

  overdueTasks.sort((a, b) => a.deadlineMs - b.deadlineMs);
  return overdueTasks.map((entry) => entry.id);
}

/** Оптимистично применяет перемещение задачи к кешу доски до ответа сервера. */
function applyOptimisticMove(board: BoardDto, input: MoveTaskInput): BoardDto {
  let movedTask: TaskDto | null = null;
  for (const column of board.columns) {
    const found = column.tasks.find((task) => task.id === input.taskId);
    if (found) {
      movedTask = found;
      break;
    }
  }
  if (!movedTask) return board;

  const isOverdue =
    input.toStage === Stage.DELIVERY
      ? false
      : Boolean(movedTask.deadline && new Date(movedTask.deadline).getTime() < Date.now());

  const updatedTask: TaskDto = {
    ...movedTask,
    stage: input.toStage,
    isOverdue,
  };

  const columns: BoardColumnDto[] = board.columns.map((column) => {
    const withoutMoved = column.tasks.filter((task) => task.id !== input.taskId);
    if (column.stage !== input.toStage) {
      return { ...column, tasks: withoutMoved };
    }

    const nextTasks = [...withoutMoved];
    const afterIndex = input.afterId
      ? nextTasks.findIndex((task) => task.id === input.afterId)
      : -1;
    const beforeIndex = input.beforeId
      ? nextTasks.findIndex((task) => task.id === input.beforeId)
      : -1;

    if (afterIndex !== -1) {
      nextTasks.splice(afterIndex + 1, 0, updatedTask);
    } else if (beforeIndex !== -1) {
      nextTasks.splice(beforeIndex, 0, updatedTask);
    } else {
      nextTasks.push(updatedTask);
    }

    return { ...column, tasks: nextTasks };
  });

  return {
    ...board,
    columns,
    overdue: recomputeOverdue(columns),
  };
}

/** Применяет подтверждённый сервером результат перемещения задачи и историю доски. */
export function applyServerMove(board: BoardDto, data: TaskMoveResponse): BoardDto {
  const existing = board.columns
    .flatMap((column) => column.tasks)
    .find((task) => task.id === data.task.id);
  if (existing && existing.version > data.task.version) {
    return { ...board, history: data.history };
  }

  const columns: BoardColumnDto[] = board.columns.map((column) => {
    const withoutTask = column.tasks.filter((task) => task.id !== data.task.id);
    if (column.stage !== data.task.stage) {
      return { ...column, tasks: withoutTask };
    }

    const nextTasks = [...withoutTask, data.task].sort(compareRank);
    return { ...column, tasks: nextTasks };
  });

  return {
    ...board,
    columns,
    overdue: recomputeOverdue(columns),
    history: data.history,
  };
}

/**
 * Перемещение задачи на канбан-доске с оптимистичным обновлением,
 * откатом при ошибке и показом доступных этапов при запрещённом переходе.
 */
export function useMoveTask(projectId: string) {
  const queryClient = useQueryClient();

  return useMutation<TaskMoveResponse, Error, MoveTaskInput, MoveTaskContext>({
    mutationFn: ({ taskId, ...dto }: MoveTaskInput) => boardApi.moveTask(projectId, taskId, dto),

    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: boardKey(projectId) });
      const previousBoard = queryClient.getQueryData<BoardDto>(boardKey(projectId));

      if (previousBoard) {
        queryClient.setQueryData<BoardDto>(boardKey(projectId), (current) =>
          current ? applyOptimisticMove(current, input) : current,
        );
      }

      return { previousBoard };
    },

    onError: (error, _variables, context) => {
      if (context?.previousBoard) {
        queryClient.setQueryData(boardKey(projectId), context.previousBoard);
      }

      if (error instanceof ApiRequestError && error.code === 'STAGE_TRANSITION_FORBIDDEN') {
        const allowedStages = extractAllowedStages(error.value);
        if (allowedStages.length > 0) {
          const labels = allowedStages.map((stage) => STAGE_LABELS[stage]);
          toast.error(`Переход недоступен. Допустимые этапы: ${labels.join(', ')}`);
        } else {
          toast.error(error.message);
        }
        return;
      }

      if (
        error instanceof ApiRequestError &&
        (error.status === 409 || error.code === 'TASK_VERSION_CONFLICT')
      ) {
        toast.error(error.message || 'Карточка была изменена другим участником');
        void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
        return;
      }

      if (error instanceof ApiRequestError) {
        toast.error(error.message);
        void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
        return;
      }

      toast.error('Не удалось переместить задачу');
      void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
    },

    onSuccess: (data) => {
      queryClient.setQueryData<BoardDto>(boardKey(projectId), (current) =>
        current ? applyServerMove(current, data) : current,
      );
    },
  });
}
