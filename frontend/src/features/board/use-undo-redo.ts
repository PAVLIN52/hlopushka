'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';
import { toast } from 'sonner';

import type { BoardDto } from '@hlopushka/shared';

import { ApiRequestError } from '@/lib/api-client';

import { boardApi, type TaskMoveResponse } from './api';
import { boardKey } from './use-board';
import { applyServerMove } from './use-move-task';

/** Параметры хука отмены и повтора перемещений на доске. */
export interface UseUndoRedoOptions {
  canUndo: boolean;
  canRedo: boolean;
  enabled?: boolean;
}

/** Возвращаемые действия и состояние загрузки для отмены и повтора. */
export interface UseUndoRedoResult {
  undo: () => void;
  redo: () => void;
  isUndoing: boolean;
  isRedoing: boolean;
  isPending: boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

function describeUndoRedoError(action: 'undo' | 'redo', error: unknown): string {
  const fallback =
    action === 'undo' ? 'Не удалось отменить перемещение' : 'Не удалось повторить перемещение';

  if (!(error instanceof ApiRequestError)) return fallback;

  if (error.status === 409 || error.code === 'TASK_VERSION_CONFLICT') {
    return error.message || 'Карточку уже изменил другой участник. Доска обновлена.';
  }
  if (error.status === 404 || error.code === 'TASK_NOT_FOUND') {
    return error.message || 'Карточка была удалена. Доска обновлена.';
  }
  return error.message || fallback;
}

/**
 * Хук отмены и повтора перемещений карточек (FR-018…020):
 * обрабатывает кнопки, сочетания Cmd/Ctrl+Z и Cmd/Ctrl+Shift+Z,
 * а при отказе показывает toast и перечитывает актуальную доску.
 */
export function useUndoRedo(
  projectId: string,
  { canUndo, canRedo, enabled = true }: UseUndoRedoOptions,
): UseUndoRedoResult {
  const queryClient = useQueryClient();
  const inFlightRef = useRef(false);

  const applyResult = useCallback(
    (data: TaskMoveResponse) => {
      queryClient.setQueryData<BoardDto>(boardKey(projectId), (current) =>
        current ? applyServerMove(current, data) : current,
      );
    },
    [projectId, queryClient],
  );

  const handleFailure = useCallback(
    (action: 'undo' | 'redo', error: unknown) => {
      toast.error(describeUndoRedoError(action, error));
      void queryClient.invalidateQueries({ queryKey: boardKey(projectId) });
    },
    [projectId, queryClient],
  );

  const undoMutation = useMutation<TaskMoveResponse, Error>({
    mutationFn: () => boardApi.undoBoard(projectId),
    onSuccess: applyResult,
    onError: (error) => handleFailure('undo', error),
    onSettled: () => {
      inFlightRef.current = false;
    },
  });

  const redoMutation = useMutation<TaskMoveResponse, Error>({
    mutationFn: () => boardApi.redoBoard(projectId),
    onSuccess: applyResult,
    onError: (error) => handleFailure('redo', error),
    onSettled: () => {
      inFlightRef.current = false;
    },
  });

  const isPending = undoMutation.isPending || redoMutation.isPending;

  const undo = useCallback(() => {
    if (!enabled || !canUndo || isPending || inFlightRef.current) return;
    inFlightRef.current = true;
    undoMutation.mutate();
  }, [canUndo, enabled, isPending, undoMutation]);

  const redo = useCallback(() => {
    if (!enabled || !canRedo || isPending || inFlightRef.current) return;
    inFlightRef.current = true;
    redoMutation.mutate();
  }, [canRedo, enabled, isPending, redoMutation]);

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.altKey || isEditableTarget(event.target)) return;

      const hasPrimaryModifier = event.metaKey || event.ctrlKey;
      if (!hasPrimaryModifier) return;

      const isZKey = event.code === 'KeyZ' || event.key.toLowerCase() === 'z';
      const isCtrlY =
        !event.metaKey &&
        event.ctrlKey &&
        !event.shiftKey &&
        (event.code === 'KeyY' || event.key.toLowerCase() === 'y');

      if (isCtrlY || (isZKey && event.shiftKey)) {
        event.preventDefault();
        redo();
        return;
      }

      if (isZKey && !event.shiftKey) {
        event.preventDefault();
        undo();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [enabled, redo, undo]);

  return {
    undo,
    redo,
    isUndoing: undoMutation.isPending,
    isRedoing: redoMutation.isPending,
    isPending,
  };
}
