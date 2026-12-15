'use client';

import { CalendarDays, FolderKanban, Plug, Users } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';

import { AddStudioMemberDialog } from '@/components/studios/add-studio-member-dialog';
import { StudioMemberList } from '@/components/studios/studio-member-list';
import { useSession } from '@/features/auth/use-session';
import { usePermissions } from '@/features/projects/use-permissions';
import { useStudioMembers } from '@/features/studios/use-studio-members';
import { useStudio } from '@/features/studios/use-studios';
import { ApiRequestError } from '@/lib/api-client';

/** Страница списка сотрудников студии и управления составом (US2, FR-008). */
export default function StudioMembersPage() {
  const params = useParams<{ studioId: string }>();
  const studioId = typeof params.studioId === 'string' ? params.studioId : '';

  const studioQuery = useStudio(studioId);
  const { isHead, canManage } = usePermissions(studioQuery.data?.myRole);
  const membersQuery = useStudioMembers(studioQuery.data ? studioId : undefined);
  const sessionQuery = useSession();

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
        <div className="h-56 animate-pulse rounded-xl bg-muted" />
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
              ? 'Управление сотрудниками и ролями студии'
              : 'Участники студии и их роли'}
          </p>
        </div>
        {canManage && <AddStudioMemberDialog studioId={studio.id} />}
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
          className="inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <CalendarDays className="size-4" />
          Календарь
        </Link>
        <Link
          href={`/studios/${studio.id}/members`}
          aria-current="page"
          className="inline-flex items-center gap-1.5 border-b-2 border-primary px-3 py-2 text-sm font-medium text-foreground"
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

      {membersQuery.isPending ? (
        <div className="space-y-2 rounded-xl border bg-background p-4">
          {[0, 1, 2].map((item) => (
            <div key={item} className="h-10 animate-pulse rounded-md bg-muted" />
          ))}
        </div>
      ) : membersQuery.error ? (
        <Alert variant="destructive">
          <AlertTitle>Не удалось загрузить сотрудников</AlertTitle>
          <AlertDescription>
            {membersQuery.error instanceof ApiRequestError
              ? membersQuery.error.message
              : 'Проверьте соединение с сервером и попробуйте ещё раз.'}
          </AlertDescription>
        </Alert>
      ) : (
        <StudioMemberList
          studioId={studio.id}
          members={membersQuery.data}
          isHead={canManage}
          currentUserId={sessionQuery.data?.id}
        />
      )}
    </div>
  );
}
