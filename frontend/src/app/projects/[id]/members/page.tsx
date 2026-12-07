'use client';

import { useParams } from 'next/navigation';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

import { AddProjectMemberDialog } from '@/components/projects/add-project-member-dialog';
import { ProjectMemberList } from '@/components/projects/project-member-list';
import { useSession } from '@/features/auth/use-session';
import { usePermissions } from '@/features/projects/use-permissions';
import { useProjectMembers } from '@/features/projects/use-project-members';
import { useProject } from '@/features/projects/use-projects';
import { ApiRequestError } from '@/lib/api-client';

/** Страница участников проекта (FR-009, FR-011). */
export default function ProjectMembersPage() {
  const params = useParams<{ id: string }>();
  const projectId = typeof params.id === 'string' ? params.id : '';

  const projectQuery = useProject(projectId);
  const { canManage } = usePermissions(projectQuery.data?.myRole);
  const membersQuery = useProjectMembers(projectQuery.data ? projectId : undefined);
  const sessionQuery = useSession();

  if (!projectQuery.data) return null;

  const project = projectQuery.data;
  const connectedUserIds = membersQuery.data?.map((member) => member.user.id) ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-lg font-semibold tracking-tight">Участники проекта</h2>
        {canManage && (
          <AddProjectMemberDialog
            projectId={project.id}
            studioId={project.studioId}
            connectedUserIds={connectedUserIds}
          />
        )}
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
          isHead={canManage}
          currentUserId={sessionQuery.data?.id}
        />
      )}
    </div>
  );
}
