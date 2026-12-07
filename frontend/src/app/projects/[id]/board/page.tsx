'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

import type { Stage, TaskDto } from '@hlopushka/shared';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { buttonVariants } from '@/components/ui/button';

import { BoardToolbar } from '@/components/kanban/board-toolbar';
import { ConnectionBanner } from '@/components/kanban/connection-banner';
import { KanbanBoard } from '@/components/kanban/kanban-board';
import { TaskDialog } from '@/components/kanban/task-dialog';
import { useBoard } from '@/features/board/use-board';
import { useBoardSocket } from '@/features/board/use-board-socket';
import { useMoveTask } from '@/features/board/use-move-task';
import { useUndoRedo } from '@/features/board/use-undo-redo';
import { usePermissions } from '@/features/projects/use-permissions';
import { useProject } from '@/features/projects/use-projects';
import { ApiRequestError } from '@/lib/api-client';

/** Страница канбан-доски проекта (T068, T080–T084, T090–T093). */
export default function ProjectBoardPage() {
  const params = useParams<{ id: string }>();
  const projectId = typeof params.id === 'string' ? params.id : '';

  const projectQuery = useProject(projectId);
  const permissions = usePermissions(projectQuery.data?.myRole);
  const boardSocket = useBoardSocket(projectId, { enabled: Boolean(projectQuery.data) });
  const boardQuery = useBoard(projectQuery.data && !boardSocket.accessRevoked ? projectId : undefined, {
    refetchInterval: boardSocket.isOffline ? 60_000 : false,
  });
  const moveTask = useMoveTask(projectId);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<'create' | 'edit'>('create');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [initialStage, setInitialStage] = useState<Stage | undefined>(undefined);

  const selectedTask = useMemo<TaskDto | null>(() => {
    if (!selectedTaskId || !boardQuery.data) return null;
    for (const column of boardQuery.data.columns) {
      const found = column.tasks.find((task) => task.id === selectedTaskId);
      if (found) return found;
    }
    return null;
  }, [boardQuery.data, selectedTaskId]);

  useEffect(() => {
    if (dialogOpen && dialogMode === 'edit' && selectedTaskId && boardQuery.data && !selectedTask) {
      setDialogOpen(false);
      setSelectedTaskId(null);
      toast.info('Задача была удалена');
    }
  }, [boardQuery.data, dialogMode, dialogOpen, selectedTask, selectedTaskId]);

  useEffect(() => {
    if (dialogOpen && dialogMode === 'create' && !permissions.canManageTasks) {
      setDialogOpen(false);
    }
  }, [dialogMode, dialogOpen, permissions.canManageTasks]);

  const canUndo = boardQuery.data?.history.canUndo ?? false;
  const canRedo = boardQuery.data?.history.canRedo ?? false;
  const undoRedo = useUndoRedo(projectId, {
    canUndo,
    canRedo,
    enabled: Boolean(
      projectQuery.data &&
        boardQuery.data &&
        permissions.canMoveTasks &&
        !dialogOpen &&
        !boardSocket.accessRevoked,
    ),
  });

  if (!projectQuery.data) return null;

  if (boardSocket.accessRevoked) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <Alert variant="destructive" data-testid="access-revoked-alert">
          <AlertTitle>Доступ к проекту закрыт</AlertTitle>
          <AlertDescription>
            {boardSocket.accessRevokedMessage ?? 'У вас больше нет доступа к этой доске.'}
          </AlertDescription>
        </Alert>
        <Link href="/projects" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
          Вернуться к проектам
        </Link>
      </div>
    );
  }

  const project = projectQuery.data;
  const { canManageTasks, canMoveTasks } = permissions;
  const overdueCount = boardQuery.data?.overdue.length ?? 0;

  const handleOpenCreate = (stage?: Stage) => {
    if (!canManageTasks) return;
    setDialogMode('create');
    setSelectedTaskId(null);
    setInitialStage(stage);
    setDialogOpen(true);
  };

  const handleSelectTask = (task: TaskDto) => {
    setDialogMode('edit');
    setSelectedTaskId(task.id);
    setInitialStage(undefined);
    setDialogOpen(true);
  };

  const handleDialogOpenChange = (nextOpen: boolean) => {
    setDialogOpen(nextOpen);
    if (!nextOpen) {
      setSelectedTaskId(null);
    }
  };

  return (
    <div className="space-y-4">
      <ConnectionBanner visible={boardSocket.isOffline} />

      <BoardToolbar
        overdueCount={overdueCount}
        canManageTasks={canManageTasks}
        canMoveTasks={canMoveTasks}
        canUndo={canUndo}
        canRedo={canRedo}
        isHistoryPending={undoRedo.isPending}
        onUndo={undoRedo.undo}
        onRedo={undoRedo.redo}
        onCreateTask={canManageTasks ? () => handleOpenCreate() : undefined}
      />

      {boardQuery.isPending ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          {[0, 1, 2, 3, 4, 5].map((column) => (
            <div key={column} className="space-y-3 rounded-xl border bg-background p-3">
              <div className="h-5 w-24 animate-pulse rounded-md bg-muted" />
              <div className="h-24 animate-pulse rounded-lg bg-muted" />
              <div className="h-20 animate-pulse rounded-lg bg-muted" />
            </div>
          ))}
        </div>
      ) : boardQuery.error ? (
        <Alert variant="destructive">
          <AlertTitle>Не удалось загрузить доску</AlertTitle>
          <AlertDescription>
            {boardQuery.error instanceof ApiRequestError
              ? boardQuery.error.message
              : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
          </AlertDescription>
        </Alert>
      ) : (
        <KanbanBoard
          board={boardQuery.data}
          canManageTasks={canManageTasks}
          canMoveTasks={canMoveTasks}
          onCreateTask={canManageTasks ? handleOpenCreate : undefined}
          onSelectTask={handleSelectTask}
          onMoveTask={canMoveTasks ? (input) => moveTask.mutate(input) : undefined}
        />
      )}

      <TaskDialog
        projectId={project.id}
        projectDueDate={project.dueDate}
        open={dialogOpen && !boardSocket.accessRevoked && (dialogMode === 'edit' || canManageTasks)}
        onOpenChange={handleDialogOpenChange}
        mode={dialogMode}
        task={selectedTask}
        initialStage={initialStage}
        canManageTasks={canManageTasks}
      />
    </div>
  );
}
