'use client';

import { ShieldCheck, ShieldOff, Trash2, Users } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

import { StudioRole, type StudioMemberDto } from '@hlopushka/shared';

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

import {
  useRemoveStudioMember,
  useUpdateStudioMemberRole,
} from '@/features/studios/use-studio-members';
import { ApiRequestError } from '@/lib/api-client';

interface StudioMemberListProps {
  studioId: string;
  members: StudioMemberDto[];
  isHead: boolean;
  currentUserId?: string;
}

function formatJoinedAt(joinedAt: string): string {
  const date = new Date(joinedAt);
  if (Number.isNaN(date.getTime())) return joinedAt;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

/** Таблица сотрудников студии с управлением ролями и удалением для руководителя (FR-008). */
export function StudioMemberList({
  studioId,
  members,
  isHead,
  currentUserId,
}: StudioMemberListProps) {
  const router = useRouter();
  const updateRole = useUpdateStudioMemberRole(studioId);
  const removeMember = useRemoveStudioMember(studioId);

  const [pendingRoleUserId, setPendingRoleUserId] = useState<string | null>(null);
  const [memberToRemove, setMemberToRemove] = useState<StudioMemberDto | null>(null);

  const handleToggleRole = (member: StudioMemberDto) => {
    const nextRole = member.role === StudioRole.HEAD ? StudioRole.MEMBER : StudioRole.HEAD;
    setPendingRoleUserId(member.user.id);
    updateRole.mutate(
      { userId: member.user.id, role: nextRole },
      {
        onSuccess: () => {
          toast.success(
            nextRole === StudioRole.HEAD
              ? `${member.user.name} назначен руководителем`
              : `С ${member.user.name} снята роль руководителя`,
          );
        },
        onError: (error) => {
          toast.error(
            error instanceof ApiRequestError ? error.message : 'Не удалось изменить роль',
          );
        },
        onSettled: () => {
          setPendingRoleUserId(null);
        },
      },
    );
  };

  const handleConfirmRemove = () => {
    if (!memberToRemove) return;
    const target = memberToRemove;
    removeMember.mutate(target.user.id, {
      onSuccess: () => {
        const isSelf = target.user.id === currentUserId;
        toast.success(
          isSelf ? 'Вы покинули студию' : `Сотрудник ${target.user.name} удалён из студии`,
        );
        setMemberToRemove(null);
        if (isSelf) {
          router.replace('/projects');
        }
      },
      onError: (error) => {
        toast.error(
          error instanceof ApiRequestError ? error.message : 'Не удалось удалить сотрудника',
        );
        setMemberToRemove(null);
      },
    });
  };

  if (members.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-background px-6 py-12 text-center">
        <div className="mb-3 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Users className="size-5" />
        </div>
        <h2 className="text-base font-medium">В студии пока нет сотрудников</h2>
        <p className="mt-1 max-w-sm text-sm text-muted-foreground">
          Добавьте участников команды по email, чтобы подключать их к проектам студии.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="overflow-hidden rounded-xl border bg-background">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="px-4">Сотрудник</TableHead>
              <TableHead className="px-4">Email</TableHead>
              <TableHead className="px-4">Роль</TableHead>
              <TableHead className="px-4">Добавлен</TableHead>
              {isHead && <TableHead className="px-4 text-right">Действия</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((member) => {
              const isCurrentUser = member.user.id === currentUserId;
              const isMemberHead = member.role === StudioRole.HEAD;
              const isUpdatingThisRole =
                updateRole.isPending && pendingRoleUserId === member.user.id;

              return (
                <TableRow key={member.user.id}>
                  <TableCell className="px-4 py-3 font-medium">
                    <div className="flex items-center gap-2">
                      <span>{member.user.name}</span>
                      {isCurrentUser && <Badge variant="outline">Вы</Badge>}
                    </div>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {member.user.email}
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <Badge variant={isMemberHead ? 'default' : 'secondary'}>
                      {isMemberHead ? 'Руководитель' : 'Сотрудник'}
                    </Badge>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {formatJoinedAt(member.joinedAt)}
                  </TableCell>
                  {isHead && (
                    <TableCell className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isUpdatingThisRole || removeMember.isPending}
                          onClick={() => handleToggleRole(member)}
                        >
                          {isMemberHead ? (
                            <ShieldOff className="size-3.5" />
                          ) : (
                            <ShieldCheck className="size-3.5" />
                          )}
                          {isMemberHead ? 'Снять роль руководителя' : 'Назначить руководителем'}
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={isUpdatingThisRole || removeMember.isPending}
                          onClick={() => setMemberToRemove(member)}
                        >
                          <Trash2 className="size-3.5" />
                          Удалить
                        </Button>
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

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
            <DialogTitle>Удалить сотрудника из студии?</DialogTitle>
            <DialogDescription>
              {memberToRemove
                ? `Удаление сотрудника ${memberToRemove.user.name} отключит его от всех проектов студии, а назначенные на него задачи останутся без исполнителя.`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose
              render={
                <Button type="button" variant="outline" disabled={removeMember.isPending} />
              }
            >
              Отмена
            </DialogClose>
            <Button
              type="button"
              variant="destructive"
              onClick={handleConfirmRemove}
              disabled={removeMember.isPending}
            >
              {removeMember.isPending ? 'Удаляем…' : 'Удалить'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
