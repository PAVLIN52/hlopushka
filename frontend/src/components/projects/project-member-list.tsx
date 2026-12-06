'use client';

import { UserMinus, Users } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { ProjectMemberDto } from '@hlopushka/shared';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

import { useRemoveProjectMember } from '@/features/projects/use-project-members';
import { ApiRequestError } from '@/lib/api-client';

import { AddProjectMemberDialog } from './add-project-member-dialog';

interface ProjectMemberListProps {
  projectId: string;
  studioId: string;
  members: ProjectMemberDto[];
  isHead: boolean;
  currentUserId?: string;
}

function formatJoinedAt(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return isoDate;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/** Таблица участников проекта с пустым состоянием и отключением для руководителя. */
export function ProjectMemberList({
  projectId,
  studioId,
  members,
  isHead,
  currentUserId,
}: ProjectMemberListProps) {
  const removeMember = useRemoveProjectMember(projectId);
  const [memberToRemove, setMemberToRemove] = useState<ProjectMemberDto | null>(null);

  const handleConfirmRemove = () => {
    if (!memberToRemove) return;

    const target = memberToRemove;
    removeMember.mutate(target.user.id, {
      onSuccess: () => {
        toast.success(`Сотрудник «${target.user.name}» отключён от проекта`);
        setMemberToRemove(null);
      },
      onError: (error) => {
        toast.error(
          error instanceof ApiRequestError
            ? error.message
            : 'Не удалось отключить сотрудника от проекта',
        );
      },
    });
  };

  if (members.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-background px-6 py-12 text-center">
        <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Users className="size-5" />
        </div>
        <h2 className="text-base font-medium">В проекте пока нет подключённых участников</h2>
        <p className="mt-1 max-w-sm text-sm text-muted-foreground">
          {isHead
            ? 'Подключите сотрудников студии, чтобы они получили доступ к проекту и могли работать с задачами.'
            : 'Участники появятся здесь, когда руководитель студии подключит сотрудников к проекту.'}
        </p>
        {isHead && (
          <div className="mt-5">
            <AddProjectMemberDialog
              projectId={projectId}
              studioId={studioId}
              connectedUserIds={[]}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="rounded-xl border bg-background">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="px-4">Участник</TableHead>
              <TableHead className="px-4">Email</TableHead>
              <TableHead className="px-4">Подключён</TableHead>
              {isHead && <TableHead className="px-4 text-right">Действия</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((member) => {
              const isCurrentUser = Boolean(currentUserId && member.user.id === currentUserId);
              return (
                <TableRow key={member.user.id}>
                  <TableCell className="px-4 py-3 font-medium">
                    <div className="flex items-center gap-2">
                      <span>{member.user.name}</span>
                      {isCurrentUser && <Badge variant="secondary">Вы</Badge>}
                    </div>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {member.user.email}
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {formatJoinedAt(member.joinedAt)}
                  </TableCell>
                  {isHead && (
                    <TableCell className="px-4 py-3 text-right">
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => setMemberToRemove(member)}
                      >
                        <UserMinus className="size-3.5" />
                        Отключить
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {isHead && (
        <Dialog
          open={Boolean(memberToRemove)}
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !removeMember.isPending) {
              setMemberToRemove(null);
            }
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Отключить сотрудника от проекта?</DialogTitle>
              <DialogDescription>
                {memberToRemove && (
                  <>
                    Сотрудник «{memberToRemove.user.name}» потеряет доступ к проекту (если не
                    является руководителем студии), а все его назначенные задачи в этом проекте
                    останутся без исполнителя.
                  </>
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose
                render={<Button type="button" variant="outline" disabled={removeMember.isPending} />}
              >
                Отмена
              </DialogClose>
              <Button
                type="button"
                variant="destructive"
                onClick={handleConfirmRemove}
                disabled={removeMember.isPending}
              >
                {removeMember.isPending ? 'Отключаем…' : 'Отключить'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
