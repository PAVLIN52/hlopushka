'use client';

import { CalendarDays, FolderKanban, Plug, Users } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

import type { ProjectEventDto } from '@hlopushka/shared';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';

import { CalendarView } from '@/components/calendar/calendar-view';
import { EventDialog } from '@/components/calendar/event-dialog';
import { useSession } from '@/features/auth/use-session';
import { useStudioCalendar } from '@/features/calendar/use-studio-calendar';
import { usePermissions } from '@/features/projects/use-permissions';
import { useProjectMembers } from '@/features/projects/use-project-members';
import { useStudio } from '@/features/studios/use-studios';
import { ApiRequestError } from '@/lib/api-client';

/** Страница сводного календаря смен и дедлайнов по всем доступным проектам студии. */
export default function StudioCalendarPage() {
  const params = useParams<{ studioId: string }>();
  const studioId = typeof params.studioId === 'string' ? params.studioId : '';

  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [createProjectId, setCreateProjectId] = useState('');
  const [defaultDate, setDefaultDate] = useState<string | undefined>(undefined);

  const studioQuery = useStudio(studioId);
  const { isHead, canManage } = usePermissions(studioQuery.data?.myRole);
  const sessionQuery = useSession();

  const calendarQuery = useStudioCalendar(studioQuery.data ? studioId : undefined, {
    projectId: selectedProjectId || undefined,
  });

  const selectedEvent = useMemo<ProjectEventDto | null>(() => {
    if (!selectedEventId || !calendarQuery.data) return null;
    return calendarQuery.data.events.find((event) => event.id === selectedEventId) ?? null;
  }, [calendarQuery.data, selectedEventId]);

  const activeDialogProjectId = selectedEvent?.projectId ?? (dialogOpen ? createProjectId : '');
  const projectMembersQuery = useProjectMembers(activeDialogProjectId || undefined);

  useEffect(() => {
    if (!studioQuery.data) return;
    try {
      window.sessionStorage.setItem('hlopushka:lastStudioId', studioQuery.data.id);
    } catch {
      // Игнорируем недоступность sessionStorage.
    }
  }, [studioQuery.data]);

  if (studioQuery.isPending) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-56 animate-pulse rounded-md bg-muted" />
        <div className="h-80 animate-pulse rounded-xl bg-muted" />
      </div>
    );
  }

  if (studioQuery.error) {
    const isForbidden =
      studioQuery.error instanceof ApiRequestError && studioQuery.error.status === 403;
    const isNotFound =
      studioQuery.error instanceof ApiRequestError && studioQuery.error.status === 404;
    const title = isForbidden
      ? 'Нет доступа к студии'
      : isNotFound
        ? 'Студия не найдена'
        : 'Не удалось загрузить студию';
    const message =
      studioQuery.error instanceof ApiRequestError
        ? studioQuery.error.message
        : 'Проверьте соединение с сервером и попробуйте ещё раз.';

    return (
      <div className="mx-auto max-w-lg space-y-4">
        <Alert variant="destructive">
          <AlertTitle>{title}</AlertTitle>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
        <Link href="/projects" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
          Вернуться к моим студиям
        </Link>
      </div>
    );
  }

  const studio = studioQuery.data;
  const availableProjects = calendarQuery.data?.projects ?? [];
  const defaultTargetProjectId = selectedProjectId || availableProjects[0]?.id || '';
  const canCreateShift = canManage && Boolean(defaultTargetProjectId);

  const handleCreateClick = (dateKey?: string) => {
    if (!canCreateShift) return;
    setSelectedEventId(null);
    setCreateProjectId(defaultTargetProjectId);
    setDefaultDate(dateKey);
    setDialogOpen(true);
  };

  const handleEventClick = (event: ProjectEventDto) => {
    setSelectedEventId(event.id);
    setCreateProjectId(event.projectId);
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
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight">{studio.name}</h1>
            <Badge variant={isHead ? 'default' : 'secondary'}>
              {isHead ? 'Руководитель' : 'Сотрудник'}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {isHead
              ? 'Сводный календарь смен и дедлайнов по всем проектам студии'
              : 'Смены и дедлайны по проектам, к которым вы подключены'}
          </p>
        </div>
      </div>

      <nav aria-label="Разделы студии" className="flex items-center gap-1 border-b">
        <Link
          href={`/studios/${studio.id}/projects`}
          className="inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <FolderKanban className="size-4" />
          Проекты
        </Link>
        <Link
          href={`/studios/${studio.id}/calendar`}
          aria-current="page"
          className="inline-flex items-center gap-1.5 border-b-2 border-primary px-3 py-2 text-sm font-medium text-foreground"
        >
          <CalendarDays className="size-4" />
          Календарь
        </Link>
        <Link
          href={`/studios/${studio.id}/members`}
          className="inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <Users className="size-4" />
          Сотрудники
        </Link>
        <Link
          href={`/studios/${studio.id}/integrations`}
          className="inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <Plug className="size-4" />
          Интеграции
        </Link>
      </nav>

      {calendarQuery.error ? (
        <Alert variant="destructive">
          <AlertTitle>Не удалось загрузить календарь студии</AlertTitle>
          <AlertDescription>
            {calendarQuery.error instanceof ApiRequestError
              ? calendarQuery.error.message
              : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
          </AlertDescription>
        </Alert>
      ) : (
        <CalendarView
          events={calendarQuery.data?.events ?? []}
          deadlines={calendarQuery.data?.deadlines ?? []}
          projectDueDates={calendarQuery.data?.projectDueDates ?? []}
          projects={availableProjects}
          selectedProjectId={selectedProjectId}
          onProjectFilterChange={setSelectedProjectId}
          currentUserId={sessionQuery.data?.id}
          canCreate={canCreateShift}
          onCreateClick={canCreateShift ? handleCreateClick : undefined}
          onEventClick={handleEventClick}
          isLoading={calendarQuery.isPending}
        />
      )}

      {activeDialogProjectId && (
        <EventDialog
          projectId={activeDialogProjectId}
          open={dialogOpen && (selectedEvent !== null || canManage)}
          onOpenChange={handleDialogOpenChange}
          event={selectedEvent}
          defaultDate={defaultDate}
          members={projectMembersQuery.data ?? []}
          isHead={canManage}
          currentUserId={sessionQuery.data?.id}
        />
      )}
    </div>
  );
}
