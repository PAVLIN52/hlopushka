'use client';

import { AlertTriangle, Plus, Redo2, Undo2 } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

/** Пропсы панели управления канбан-доской. */
export interface BoardToolbarProps {
  overdueCount: number;
  canManageTasks: boolean;
  canMoveTasks?: boolean;
  canUndo: boolean;
  canRedo: boolean;
  isHistoryPending?: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onCreateTask?: () => void;
}

/** Панель доски: счётчик просроченных задач, кнопки «Отменить»/«Повторить» и создание задачи. */
export function BoardToolbar({
  overdueCount,
  canManageTasks,
  canMoveTasks = true,
  canUndo,
  canRedo,
  isHistoryPending = false,
  onUndo,
  onRedo,
  onCreateTask,
}: BoardToolbarProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {canMoveTasks && (
          <div className="flex items-center gap-1.5" role="group" aria-label="История перемещений">
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="board-undo-button"
              disabled={!canUndo || isHistoryPending}
              onClick={onUndo}
              title="Отменить перемещение (Ctrl/⌘+Z)"
            >
              <Undo2 className="size-4" />
              Отменить
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="board-redo-button"
              disabled={!canRedo || isHistoryPending}
              onClick={onRedo}
              title="Повторить перемещение (Ctrl/⌘+Shift+Z)"
            >
              <Redo2 className="size-4" />
              Повторить
            </Button>
          </div>
        )}

        {overdueCount > 0 && (
          <Badge variant="destructive" className="h-6 px-2.5 text-xs">
            <AlertTriangle className="size-3.5" />
            Просрочено: {overdueCount}
          </Badge>
        )}
      </div>

      {canManageTasks && onCreateTask && (
        <Button type="button" data-testid="create-task-button" onClick={onCreateTask}>
          <Plus className="size-4" />
          Создать задачу
        </Button>
      )}
    </div>
  );
}
