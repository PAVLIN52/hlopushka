'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';

import { StudioRole } from '@hlopushka/shared';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';

import { AddProjectMemberDialog } from '@/components/projects/add-project-member-dialog';
import { ProjectMemberList } from '@/components/projects/project-member-list';
import { useSession } from '@/features/auth/use-session';
import { useProjectMembers } from '@/features/projects/use-project-members';
import { useProject } from '@/features/projects/use-projects';
import { ApiRequestError } from '@/lib/api-client';

/** Страница участников проекта (FR-009, FR-011). */
export default function ProjectMembersPage() {
  const params = useParams<{ id: string }>();
  const projectId = typeof params.id === 'string' ? params.id : '';

  const projectQuery = useProject(projectId);
  const membersQuery = useProjectMembers(projectQuery.data ? projectId : undefined);
  const sessionQuery = useSession();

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
  const isHead = project.myRole === StudioRole.HEAD;
  const connectedUserIds = membersQuery.data?.map((member) => member.user.id) ?? [];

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

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight">{project.title}</h1>
            <Badge variant={isHead ? 'default' : 'secondary'}>
              {isHead ? 'Руководитель' : 'Сотрудник'}
            </Badge>
          </div>
          {isHead && (
            <AddProjectMemberDialog
              projectId={project.id}
              studioId={project.studioId}
              connectedUserIds={connectedUserIds}
            />
          )}
        </div>

        <nav aria-label="Разделы проекта" className="flex items-center gap-1 border-b">
          <Link
            href={`/projects/${project.id}/board`}
            className="border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            Доска
          </Link>
          <Link
            href={`/projects/${project.id}/members`}
            aria-current="page"
            className="border-b-2 border-primary px-3 py-2 text-sm font-medium text-foreground"
          >
            Участники
          </Link>
        </nav>
      </div>

      {membersQuery.isPending ? (
        <div className="space-y-2 rounded-xl border bg-background p-4">
          {[0, 1, 2].map((item) => (
            <div key={item} className="h-10 animate-pulse rounded-md bg-muted" />
          ))}
        </div>
      ) : membersQuery.error ? (
        <Alert variant="destructive">
          <AlertTitle>Не удалось загрузить участников</AlertTitle>
          <AlertDescription>
            {membersQuery.error instanceof ApiRequestError
              ? membersQuery.error.message
              : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
          </AlertDescription>
        </Alert>
      ) : (
        <ProjectMemberList
          projectId={project.id}
          studioId={project.studioId}
          members={membersQuery.data}
          isHead={isHead}
          currentUserId={sessionQuery.data?.id}
        />
      )}
    </div>
  );
}
