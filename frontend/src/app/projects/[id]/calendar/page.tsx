'use client';

import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';

import type { CalendarTaskDeadlineDto, ProjectEventDto } from '@hlopushka/shared';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

import { CalendarView } from '@/components/calendar/calendar-view';
import { EventDialog } from '@/components/calendar/event-dialog';
import { useSession } from '@/features/auth/use-session';
import { useBoard } from '@/features/board/use-board';
import { useProjectEvents } from '@/features/calendar/use-project-events';
import { usePermissions } from '@/features/projects/use-permissions';
import { useProjectMembers } from '@/features/projects/use-project-members';
import { useProject } from '@/features/projects/use-projects';
import { ApiRequestError } from '@/lib/api-client';

/** Страница календаря смен и дедлайнов проекта. */
export default function ProjectCalendarPage() {
  const params = useParams<{ id: string }>();
  const projectId = typeof params.id === 'string' ? params.id : '';

  const projectQuery = useProject(projectId);
  const { canManage } = usePermissions(projectQuery.data?.myRole);
  const sessionQuery = useSession();

  const enabledProjectId = projectQuery.data ? projectId : undefined;
  const eventsQuery = useProjectEvents(enabledProjectId);
  const boardQuery = useBoard(enabledProjectId);
  const membersQuery = useProjectMembers(enabledProjectId);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [defaultDate, setDefaultDate] = useState<string | undefined>(undefined);

  const selectedEvent = useMemo<ProjectEventDto | null>(() => {
    if (!selectedEventId || !eventsQuery.data) return null;
    return eventsQuery.data.find((event) => event.id === selectedEventId) ?? null;
  }, [eventsQuery.data, selectedEventId]);

  const deadlines = useMemo<CalendarTaskDeadlineDto[]>(() => {
    if (!boardQuery.data || !projectQuery.data) return [];
    const result: CalendarTaskDeadlineDto[] = [];
    for (const column of boardQuery.data.columns) {
      for (const task of column.tasks) {
        if (!task.deadline) continue;
        result.push({
          id: task.id,
          projectId: projectQuery.data.id,
          projectTitle: projectQuery.data.title,
          title: task.title,
          stage: task.stage,
          type: task.type,
          priority: task.priority,
          deadline: task.deadline,
          isOverdue: task.isOverdue,
          assignee: task.assignee,
        });
      }
    }
    return result;
  }, [boardQuery.data, projectQuery.data]);

  if (!projectQuery.data) return null;

  const project = projectQuery.data;

  const handleCreateClick = (dateKey?: string) => {
    if (!canManage) return;
    setSelectedEventId(null);
    setDefaultDate(dateKey);
    setDialogOpen(true);
  };

  const handleEventClick = (event: ProjectEventDto) => {
    setSelectedEventId(event.id);
    setDefaultDate(undefined);
    setDialogOpen(true);
  };

  const handleDialogOpenChange = (nextOpen: boolean) => {
    setDialogOpen(nextOpen);
    if (!nextOpen) {
      setSelectedEventId(null);
      setDefaultDate(undefined);
    }
  };

  return (
    <div className="space-y-4">
      {eventsQuery.error ? (
        <Alert variant="destructive">
          <AlertTitle>Не удалось загрузить календарь проекта</AlertTitle>
          <AlertDescription>
            {eventsQuery.error instanceof ApiRequestError
              ? eventsQuery.error.message
              : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
          </AlertDescription>
        </Alert>
      ) : (
        <CalendarView
          events={eventsQuery.data ?? []}
          deadlines={deadlines}
          projectDueDates={
            project.dueDate
              ? [
                  {
                    projectId: project.id,
                    projectTitle: project.title,
                    dueDate: project.dueDate,
                  },
                ]
              : []
          }
          currentUserId={sessionQuery.data?.id}
          canCreate={canManage}
          onCreateClick={canManage ? handleCreateClick : undefined}
          onEventClick={handleEventClick}
          isLoading={eventsQuery.isPending}
        />
      )}

      <EventDialog
        projectId={project.id}
        open={dialogOpen && (selectedEvent !== null || canManage)}
        onOpenChange={handleDialogOpenChange}
        event={selectedEvent}
        defaultDate={defaultDate}
        members={membersQuery.data ?? []}
        isHead={canManage}
        currentUserId={sessionQuery.data?.id}
      />
    </div>
  );
}
