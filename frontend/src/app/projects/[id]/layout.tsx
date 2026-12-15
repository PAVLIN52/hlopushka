'use client';

import { Calendar } from 'lucide-react';
import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';

import { usePermissions } from '@/features/projects/use-permissions';
import { useProject } from '@/features/projects/use-projects';
import { ApiRequestError } from '@/lib/api-client';

function formatDueDate(dueDate: string): string {
  const [year, month, day] = dueDate.split('-').map(Number);
  if (!year || !month || !day) return dueDate;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(year, month - 1, day));
}

/** Общий layout проекта: шапка, дата сдачи, вкладки «Доска», «Календарь», «Материалы» и «Участники», обработка 403/404. */
export default function ProjectLayout({ children }: { children: ReactNode }) {
  const params = useParams<{ id: string }>();
  const pathname = usePathname();
  const projectId = typeof params.id === 'string' ? params.id : '';

  const projectQuery = useProject(projectId);
  const { isHead } = usePermissions(projectQuery.data?.myRole);
  const studioId = projectQuery.data?.studioId;

  useEffect(() => {
    if (!studioId) return;
    try {
      window.sessionStorage.setItem('hlopushka:lastStudioId', studioId);
    } catch {
      // Хранилище может быть недоступно в приватном режиме — игнорируем.
    }
  }, [studioId]);

  if (projectQuery.isPending) {
    return (
      <div className="space-y-6">
        <div className="space-y-2">
          <div className="h-4 w-36 animate-pulse rounded-md bg-muted" />
          <div className="h-8 w-64 animate-pulse rounded-md bg-muted" />
        </div>
        <div className="h-64 animate-pulse rounded-xl bg-muted" />
      </div>
    );
  }

  if (projectQuery.error) {
    const isForbidden =
      projectQuery.error instanceof ApiRequestError &&
      (projectQuery.error.status === 403 || projectQuery.error.code === 'PROJECT_ACCESS_DENIED');
    const isNotFound =
      projectQuery.error instanceof ApiRequestError &&
      (projectQuery.error.status === 404 || projectQuery.error.code === 'PROJECT_NOT_FOUND');
    const title = isForbidden
      ? 'Нет доступа к проекту'
      : isNotFound
        ? 'Проект не найден'
        : 'Не удалось загрузить проект';
    const message =
      projectQuery.error instanceof ApiRequestError
        ? projectQuery.error.message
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

  const project = projectQuery.data;
  const boardHref = `/projects/${project.id}/board`;
  const calendarHref = `/projects/${project.id}/calendar`;
  const materialsHref = `/projects/${project.id}/materials`;
  const membersHref = `/projects/${project.id}/members`;
  const isBoardActive = pathname === boardHref || pathname.startsWith(`${boardHref}/`);
  const isCalendarActive = pathname === calendarHref || pathname.startsWith(`${calendarHref}/`);
  const isMaterialsActive = pathname === materialsHref || pathname.startsWith(`${materialsHref}/`);
  const isMembersActive = pathname === membersHref || pathname.startsWith(`${membersHref}/`);

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <div>
          <Link
            href={`/studios/${project.studioId}/projects`}
            className="text-sm text-muted-foreground transition-colors hover:text-foreground"
          >
            ← Проекты студии
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-2xl font-semibold tracking-tight">{project.title}</h1>
          <Badge variant={isHead ? 'default' : 'secondary'}>
            {isHead ? 'Руководитель' : 'Сотрудник'}
          </Badge>
          {project.dueDate && (
            <Badge variant="outline">
              <Calendar className="size-3" />
              Сдача {formatDueDate(project.dueDate)}
            </Badge>
          )}
        </div>

        <nav aria-label="Разделы проекта" className="flex items-center gap-1 border-b">
          <Link
            href={boardHref}
            aria-current={isBoardActive ? 'page' : undefined}
            className={
              isBoardActive
                ? 'border-b-2 border-primary px-3 py-2 text-sm font-medium text-foreground'
                : 'border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground'
            }
          >
            Доска
          </Link>
          <Link
            href={calendarHref}
            aria-current={isCalendarActive ? 'page' : undefined}
            className={
              isCalendarActive
                ? 'border-b-2 border-primary px-3 py-2 text-sm font-medium text-foreground'
                : 'border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground'
            }
          >
            Календарь
          </Link>
          <Link
            href={materialsHref}
            aria-current={isMaterialsActive ? 'page' : undefined}
            className={
              isMaterialsActive
                ? 'border-b-2 border-primary px-3 py-2 text-sm font-medium text-foreground'
                : 'border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground'
            }
          >
            Материалы
          </Link>
          <Link
            href={membersHref}
            aria-current={isMembersActive ? 'page' : undefined}
            className={
              isMembersActive
                ? 'border-b-2 border-primary px-3 py-2 text-sm font-medium text-foreground'
                : 'border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground'
            }
          >
            Участники
          </Link>
        </nav>
      </div>

      {children}
    </div>
  );
}
