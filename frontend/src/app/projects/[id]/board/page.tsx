'use client';

import { AlertTriangle, Plus } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useState } from 'react';

import { StudioRole, type Stage, type TaskDto } from '@hlopushka/shared';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

import { KanbanBoard } from '@/components/kanban/kanban-board';
import { TaskDialog } from '@/components/kanban/task-dialog';
import { useBoard } from '@/features/board/use-board';
import { useProject } from '@/features/projects/use-projects';
import { ApiRequestError } from '@/lib/api-client';

/** Страница канбан-доски проекта (T068). */
export default function ProjectBoardPage() {
  const params = useParams<{ id: string }>();
  const projectId = typeof params.id === 'string' ? params.id : '';

  const projectQuery = useProject(projectId);
  const boardQuery = useBoard(projectQuery.data ? projectId : undefined);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<'create' | 'edit'>('create');
  const [selectedTask, setSelectedTask] = useState<TaskDto | null>(null);
  const [initialStage, setInitialStage] = useState<Stage | undefined>(undefined);

  if (!projectQuery.data) return null;

  const project = projectQuery.data;
  const canManageTasks = project.myRole === StudioRole.HEAD;
  const overdueCount = boardQuery.data?.overdue.length ?? 0;

  const handleOpenCreate = (stage?: Stage) => {
    if (!canManageTasks) return;
    setDialogMode('create');
    setSelectedTask(null);
    setInitialStage(stage);
    setDialogOpen(true);
  };

  const handleSelectTask = (task: TaskDto) => {
    setDialogMode('edit');
    setSelectedTask(task);
    setInitialStage(undefined);
    setDialogOpen(true);
  };

  return (
    <div className="space-y-4">
      {(overdueCount > 0 || canManageTasks) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {overdueCount > 0 && (
              <Badge variant="destructive" className="h-6 px-2.5 text-xs">
                <AlertTriangle className="size-3.5" />
                Просрочено: {overdueCount}
              </Badge>
            )}
          </div>
          {canManageTasks && (
            <Button type="button" onClick={() => handleOpenCreate()}>
              <Plus className="size-4" />
              Создать задачу
            </Button>
          )}
        </div>
      )}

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
          onCreateTask={canManageTasks ? handleOpenCreate : undefined}
          onSelectTask={handleSelectTask}
        />
      )}

      <TaskDialog
        projectId={project.id}
        projectDueDate={project.dueDate}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        mode={dialogMode}
        task={selectedTask}
        initialStage={initialStage}
        canManageTasks={canManageTasks}
      />
    </div>
  );
}
